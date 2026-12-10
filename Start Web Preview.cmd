@echo off
cd /d "%~dp0"
call npm run start:web
if errorlevel 1 pause
