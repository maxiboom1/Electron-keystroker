@echo off
setlocal
cd /d "%~dp0"
"%~dp0runtime\node.exe" "%~dp0calrec-listener.cjs" %*
set "calrecDiagnosticExit=%errorlevel%"
echo.
echo Diagnostic finished. Send back the matching .jsonl and .txt files from logs.
if "%~1"=="" pause
exit /b %calrecDiagnosticExit%

