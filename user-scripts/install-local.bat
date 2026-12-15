@echo off
rem Install this checkout into a local DSH profile for review.
setlocal
cd /d "%~dp0.."
node "%~dp0install-local.mjs" %*
if errorlevel 1 exit /b 1
