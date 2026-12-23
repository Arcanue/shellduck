@echo off
rem Ducky Games hook writer for Windows: runs ducky-report.mjs (beside this file) with Node.
rem Never fails the agent: without Node it prints {} (nothing for `permission`) and exits 0.
node "%~dp0ducky-report.mjs" %* 2>nul
if errorlevel 9009 if /i not "%~2"=="permission" echo {}
exit /b 0
