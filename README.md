# Study desk

A shared study tracker for two people: a web app with a live dashboard, and a browser extension that records time on your study sites.

## Features

- Automatic tracking on the sites you choose, including pages with videos
- Live status for both of you, shared chat and nudges
- Today’s timeline and session list
- Insights: time per day, study heatmap, subjects and time studied together
- Manual logging for offline study

## Project structure

```
extension/          Chrome and Edge extension
extension-firefox/  Firefox extension
server/             Express and Socket.IO server
server/public/      Web app
```

## Run the server

You need Node.js 20.6 or newer and a MongoDB database.

```bash
cd server
npm install
cp .env.example .env
npm start
```

| Variable | Meaning | Default |
| --- | --- | --- |
| `MONGODB_URI` | MongoDB connection string | required |
| `PORT` | Server port | `4000` |
| `RESET_TZ` | Time zone for the daily chat reset | `Asia/Kolkata` |
| `NAMES` | The two names, separated by a comma | `Me,Partner` |

Open `http://localhost:4000`.

If your host supplies environment variables itself and there is no `.env` file, use `node server.js` as the start command.

## Install the extension

**Chrome or Edge:** open the extensions page, turn on Developer mode, click **Load unpacked** and choose `extension/`.

**Firefox 142 or newer:** for testing, open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on** and choose `extension-firefox/manifest.json`. For a permanent install, have Mozilla sign it as an unlisted add-on. Allow it to access all websites.

## Connect

1. Open the web app and choose your name.
2. In the extension’s **Connection settings**, enter the same address and save.
3. Reload the web app tab.
4. Add your study sites in the web app’s Settings.

## When time is counted

- A study site is in the active tab and you have used the mouse or keyboard in the last 3 minutes.
- A video playing on that tab counts without any input, even if another app is in front.
- A paused video, a locked screen or a non-study tab does not count.

## Privacy and security

There is no login: anyone who has the server address can choose either name and see the data. Keep the address private, and never commit `.env`.