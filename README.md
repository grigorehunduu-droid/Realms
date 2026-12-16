# Realms

Adds a political map on top of [squaremap](https://github.com/jpenilla/squaremap): kingdoms, empires, regions, cities,
landmarks and roads, drawn **on the website** (password-protected editor) or **in game** with commands.

Features: kings, members, flags, wars and alliances, chunk claims, landmark icons linked to events, portal links,
search, distance measure, map history by day, personal "my homes" links, phone layout, and Manhunt mode (hides tagged players).

- `/realm help` - everything
- `/realm mymap` - your personal map link
- `/realm claim` / `unclaim`, `/realm king <realm> <player>`, `/realm member add <realm> <player>`, `/realm flag <realm> <emoji>`
- `/realm password` - show the editor password (admins)

Serves the map itself on `web-port` (default 8125) - turn off squaremap's internal webserver.
Permission: `realms.edit` (op by default). Requires **squaremap**.
## Build

Needs **JDK 25** and the Paper 26.2 server jar (or `paper-api` 26.2).

```
javac --release 25 -encoding UTF-8 -cp paper-26.2.jar;libraries/* -d build src/**/*.java
copy src\*.yml build\
jar --create --file Realms-1.0.0.jar -C build .
```

Or grab the ready jar from **Releases**, drop it in `plugins/` and restart.
Made for **Paper 26.2**.
