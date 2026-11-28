@echo off
rem Starts a local web server for this site and opens it in the browser.
rem Browsers block the site's scripts when index.html is opened directly from disk.
rem Close the server window to stop it.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0swf2html5\runtime\serve.ps1"
if errorlevel 1 pause
