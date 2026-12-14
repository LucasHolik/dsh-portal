@echo off
rem Cut a release from main and stop before publishing. The argument is the new version.
setlocal
cd /d "%~dp0.."
node "%~dp0release.mjs" %*
if errorlevel 1 exit /b 1
