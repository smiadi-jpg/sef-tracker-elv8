@echo off
setlocal
cd /d "%~dp0"
title SEF Tracker x elv8 - Deploy to Cloudflare
where npx >nul 2>nul || (
  echo.
  echo Node.js is not installed. Install the LTS version from https://nodejs.org then open this file again.
  pause & exit /b 1
)
echo.
echo [1/2] Sign in to Cloudflare in the browser window that opens...
call npx --yes wrangler@4 login || (pause & exit /b 1)
echo.
echo [2/2] Uploading the platform...
call npx --yes wrangler@4 deploy || (pause & exit /b 1)
echo.
echo Done. The link is shown above (ends with .workers.dev).
pause
