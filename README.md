# Rahnuma V2

### Transit data

`public/data/transit.json` is the committed runtime dataset. Normal development and production builds use that file as-is and do not need network access.

Run `npm run transit:update` to refresh transit details from the [PakBus published downloads](https://pakbus.app/data). The updater reads the feed listing, verifies the catalogue and GTFS SHA-256 hashes advertised there, parses the GTFS archive, and refreshes matching Islamabad/Rawalpindi route patterns, stops, fares, timetables, and shapes. It validates the frozen route catalogue before atomically replacing the runtime file. A short import report is written to `reports/pakbus_import.md`.

The public catalogue remains frozen at 35 routes: 4 Metrobus, 24 Islamabad/CDA, and 7 Rawalpindi Electric Bus. The 104 hidden routes remain in the internal reference data, including 88 unverified wagon/local-service records. Public routing and autocomplete use only the eligible public routes and their logical places. Six frozen public services currently have no matching route in the PakBus Twin Cities catalogue; their last frozen Rahnuma records are preserved and listed in the import report instead of being silently removed.

`places` are generated search labels that point to one or more physical stops. Journey planning follows ordered stop IDs. Planned, suspended, historical, and hidden records are excluded from public routing. Missing fares, schedules, and shapes remain missing.

Run `npm test`, `npm run typecheck`, `npm run lint`, and `npm run build` for local checks. Only `npm run transit:update` requires internet access. No production deployment is configured.
