# Local web server for a swf2html5 site. Windows only, nothing to install.
# start.cmd at the site root runs this script. It serves only the site folder,
# only to this computer (localhost), and opens the start page in the browser.
# Close the window to stop the server.
param([int]$Port = 8080, [switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path.TrimEnd('\')
$types = @{
  '.html' = 'text/html; charset=utf-8'; '.mjs' = 'text/javascript; charset=utf-8'; '.js' = 'text/javascript; charset=utf-8'
  '.css' = 'text/css; charset=utf-8'; '.json' = 'application/json; charset=utf-8'; '.xml' = 'text/xml; charset=utf-8'
  '.txt' = 'text/plain; charset=utf-8'; '.png' = 'image/png'; '.jpg' = 'image/jpeg'; '.jpeg' = 'image/jpeg'
  '.gif' = 'image/gif'; '.svg' = 'image/svg+xml'; '.mp3' = 'audio/mpeg'; '.mp4' = 'video/mp4'; '.flv' = 'video/x-flv'
}

$listener = $null
for ($p = $Port; $p -lt $Port + 20; $p++) {
  $l = New-Object System.Net.HttpListener
  $l.Prefixes.Add("http://localhost:$p/")
  try { $l.Start(); $listener = $l; break } catch { $l.Close() }
}
if (-not $listener) { Write-Host "No free port between $Port and $($Port + 19)."; exit 1 }
$url = "http://localhost:$p/"
Write-Host "Serving $root"
Write-Host "Open $url in your browser. Close this window to stop the server."
if (-not $NoBrowser) { Start-Process $url }

$buffer = New-Object byte[] 65536
while ($listener.IsListening) {
  $ctx = $listener.GetContext()
  $req = $ctx.Request; $res = $ctx.Response
  try {
    $rel = [Uri]::UnescapeDataString($req.Url.AbsolutePath).TrimStart('/')
    if ($rel -eq '') { $rel = 'index.html' }
    $path = [IO.Path]::GetFullPath([IO.Path]::Combine($root, $rel.Replace('/', '\')))
    if (-not $path.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase) -or -not [IO.File]::Exists($path)) {
      $res.StatusCode = 404
      continue
    }
    $ext = [IO.Path]::GetExtension($path).ToLowerInvariant()
    $res.ContentType = if ($types.ContainsKey($ext)) { $types[$ext] } else { 'application/octet-stream' }
    $res.AddHeader('Cache-Control', 'no-cache')
    $res.AddHeader('Accept-Ranges', 'bytes')
    $fs = [IO.File]::OpenRead($path)
    try {
      $len = $fs.Length; $start = [int64]0; $end = $len - 1
      # Range requests let <audio> seek, which the player uses for stream sounds.
      if ($req.Headers['Range'] -match '^bytes=(\d*)-(\d*)$' -and $len -gt 0) {
        if ($Matches[1] -ne '') {
          $start = [int64]$Matches[1]
          if ($Matches[2] -ne '') { $end = [Math]::Min([int64]$Matches[2], $len - 1) }
        } elseif ($Matches[2] -ne '') {
          $start = [Math]::Max([int64]0, $len - [int64]$Matches[2])
        }
        if ($start -gt $end) {
          $res.StatusCode = 416; $res.AddHeader('Content-Range', "bytes */$len")
          continue
        }
        $res.StatusCode = 206; $res.AddHeader('Content-Range', "bytes $start-$end/$len")
      }
      $left = $end - $start + 1
      $res.ContentLength64 = $left
      if ($req.HttpMethod -eq 'HEAD') { continue }
      $fs.Position = $start
      while ($left -gt 0) {
        $n = $fs.Read($buffer, 0, [int][Math]::Min($buffer.Length, $left))
        if ($n -le 0) { break }
        $res.OutputStream.Write($buffer, 0, $n); $left -= $n
      }
    } finally { $fs.Close() }
  } catch {
    # The browser cancelled the request, or the path was invalid.
    try { $res.StatusCode = 500 } catch { }
  } finally {
    try { $res.Close() } catch { }
  }
}
