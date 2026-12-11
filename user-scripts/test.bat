@echo off
rem Run the test suite. Extra arguments are passed to the test runner.
setlocal
cd /d "%~dp0.."
call npm test -- %*
if errorlevel 1 exit /b 1
