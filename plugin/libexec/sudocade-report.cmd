@echo off
rem Sudocade hook writer for Windows: runs sudocade-report.mjs (beside this file) with Node.
rem Never fails the agent: without Node it prints {} (nothing for `permission`) and exits 0.
node "%~dp0sudocade-report.mjs" %* 2>nul
if errorlevel 9009 if /i not "%~2"=="permission" echo {}
exit /b 0
