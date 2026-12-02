@echo off
title Aplikasi RB - Pengajuan Anggaran dan Jurnal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo Node.js tidak ditemukan.
  echo Install Node.js versi 22 atau lebih baru dari https://nodejs.org
  echo lalu jalankan file ini lagi.
  echo.
  pause
  exit /b 1
)

powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 http://127.0.0.1:3000/api/health | Out-Null; exit 0 } catch { exit 1 }"
if %errorlevel%==0 (
  echo Server sudah berjalan di http://127.0.0.1:3000
  start "" http://127.0.0.1:3000
  timeout /t 2 >nul
  exit /b 0
)

echo.
echo Menyalakan server Aplikasi RB...
echo Jangan tutup jendela ini selama aplikasi dipakai.
echo.
start "" /b powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 2; Start-Process 'http://127.0.0.1:3000'"
node server.js

echo.
echo Server berhenti. Periksa pesan kesalahan di atas.
pause
