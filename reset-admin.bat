@echo off
cd /d "%~dp0"
echo Little Leaf Bloom - reset an admin password
echo.
call npm install --no-audit --no-fund >nul 2>nul
node tools\reset-admin.js
pause
