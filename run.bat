@echo off
REM SHEET (cc.sht) - standalone browser window
cd /d "%~dp0"
python run-standalone.py %*
if errorlevel 1 pause
