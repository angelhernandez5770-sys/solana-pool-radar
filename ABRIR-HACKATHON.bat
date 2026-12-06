@echo off
rem Abre el LP Analyzer (version hackathon Long Tail) con un solo clic.
rem Puerto 8750, para no chocar con el proyecto original, que usa el 8741.
rem La clave de CoinGecko se lee de .env; nunca llega al navegador.
cd /d "%~dp0"
netstat -ano | findstr /R /C:":8750 .*LISTENING" >nul 2>nul
if %errorlevel%==0 goto open
start "LP Analyzer hackathon" /min cmd /c "python serve.py"
timeout /t 2 /nobreak >nul
:open
start "" "http://localhost:8750/"
