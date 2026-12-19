# Crown Hold

[Русская версия](README.ru.md)

Crown Hold is a holding game for the CROWN token: players lock tokens and receive payouts. Repository: server, payout logic, widget and web client.

## Stack

Node.js, SQLite, TON

## Run

```bash
npm install
cp .env.example .env   # fill in your own values
node server.mjs
```

The repository does not contain any secrets, player data, databases or logs. Every runtime secret is read from environment variables (see `.env.example`).

## Links

- (none)

## Status

This is a snapshot of a live production game. Changes made by the game's autopilot and developers are synchronized here once a day as real code changes.

## License

All rights reserved (see `LICENSE`).
