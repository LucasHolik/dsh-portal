@echo off
rem Install the toolchain for this repository.
setlocal
cd /d "%~dp0.."
call npm install
if errorlevel 1 exit /b 1
