@echo off
cd /d "%~dp0"
echo Little Leaf Bloom - restore from backup
echo Close the start.bat window before continuing.
echo.
call npm install --no-audit --no-fund >nul 2>nul
node tools\restore.js %*
pause
