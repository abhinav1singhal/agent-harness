# App

TypeScript, React + Vite, Fastify and SQLite.

## Run it

    npm install
    npm run build      # builds the browser app into web/dist
    npm start          # http://localhost:3000 (set PORT to change)

## Check it

    npm run verify     # typecheck, tests, build, and a boot check

## Layout

- `src/server.ts` API routes and static files. `src/db.ts` database and migrations.
- `migrations/NNNN_name.sql` schema changes, applied in order on start.
- `web/src` the React app. `test/` tests. The database file lives in `data/` (not committed).
