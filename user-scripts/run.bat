@echo off
rem Run the plugin against a local DSH profile during development.
setlocal
cd /d "%~dp0.."
call npm run dev
if errorlevel 1 exit /b 1
