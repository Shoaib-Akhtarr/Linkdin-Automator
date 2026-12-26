@echo off
cd /d "%~dp0"
title AutoApply AI - New Laptop Setup
color 0B

echo ================================================================
echo         AutoApply AI - First-Time Laptop Setup Wizard
echo ================================================================
echo.

echo [1/5] Checking Node.js...
where node >nul 2>&1
if %errorlevel% neq 0 (
    echo [ERROR] Node.js is NOT installed or not in PATH!
    echo Please download and install Node.js LTS from: https://nodejs.org/
    pause
    exit /b 1
)
for /f "tokens=*" %%v in ('node -v') do echo   Found Node.js %%v

echo [2/5] Checking Python...
where python >nul 2>&1
if %errorlevel% neq 0 (
    echo [WARNING] Python is not found in PATH.
    echo ATS & HN job finder scripts require Python 3: https://www.python.org/downloads/
) else (
    for /f "tokens=*" %%v in ('python --version') do echo   Found %%v
)

echo [3/5] Checking Google Chrome...
if exist "C:\Program Files\Google\Chrome\Application\chrome.exe" (
    echo   Found Google Chrome
) else if exist "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe" (
    echo   Found Google Chrome x86
) else (
    echo [WARNING] Google Chrome not found in default Program Files path.
    echo Please install Google Chrome: https://www.google.com/chrome/
)

echo.
echo [4/5] Installing Node.js dependencies (npm install)...
call npm install
if %errorlevel% neq 0 (
    echo [ERROR] npm install failed. Check your internet connection and try again.
    pause
    exit /b 1
)

echo.
echo [5/5] Preparing local folders and .env file...
if not exist "data\tailored_cvs" mkdir "data\tailored_cvs"
if not exist ".env" (
    copy ".env.example" ".env" >nul
    echo   Created .env from .env.example (please add your GROQ_API_KEY in .env)
) else (
    echo   .env already exists, keeping your existing settings.
)

echo.
echo ================================================================
echo   SETUP COMPLETE! Next steps before your first run:
echo ================================================================
echo   1. Open ".env" and paste your GROQ_API_KEY (from console.groq.com)
echo   2. Replace "assets\resume.pdf" and "assets\resume.txt" with your CV
echo   3. Update "config\profile.json" and "config\settings.json"
echo      (or edit your profile directly inside the Dashboard UI!)
echo   4. Double-click "FIX_AND_START.bat" (or "START_DESKTOP_APP.bat")
echo      and log in to LinkedIn / Wellfound in the Chrome window.
echo ================================================================
echo.
pause
