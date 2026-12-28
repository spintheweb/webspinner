# Spin the Web Scripts

`stwScripts` contains the browser client source (`stwClient.js`) for Spin the
Web portals and Spin the Web Studio.

`npm run build:client` (and `npm run dev:tasks`) minifies
`stwScripts/stwClient.js` into `public/scripts/stwClient.js`, which is the
artifact served and deployed by Webspinner.
