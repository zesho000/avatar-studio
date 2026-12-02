@echo off
REM Avatar Studio - one double-click to run on Windows. Keep this window open while you use it.
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 goto NONODE

REM First run only: set up the caption tool (Python). Skipped if Python is missing.
if exist ".venv\Scripts\python.exe" goto RUN
where py >nul 2>nul
if errorlevel 1 goto NOPY
echo First run: setting up the caption tool (Python). This takes a few minutes, once.
py -3 -m venv .venv
".venv\Scripts\python.exe" -m pip install -q -r requirements.txt
goto RUN

:NOPY
echo [!] Python 3 was not found, so captions will be off.
echo     To turn captions on, install Python 3 from https://www.python.org/downloads/
echo     (tick "Add python.exe to PATH"), then run this file again.
echo.

:RUN
echo Starting Avatar Studio...
echo A browser tab will open at  http://127.0.0.1:4870
echo (If it says "can't connect", wait 3 seconds and refresh.)
echo The first video downloads a voice model once (about 500 MB), so it needs the internet.
echo.
start "" http://127.0.0.1:4870
node server.js
goto END

:NONODE
echo [X] Node.js is not installed.
echo     Install Node 22 or newer from https://nodejs.org , then double-click this file again.
pause
exit /b 1

:END
echo.
echo Avatar Studio has stopped. You can close this window.
pause
