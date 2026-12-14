# Rahnuma Pakistan

> **Public transport navigation for Islamabad & Rawalpindi**

**GitHub:** [Rahnuma V2](https://github.com/mabdullahamjad/Rahnuma)

**Previous version:** [Rahnuma V1](https://github.com/mabdullahamjad/rahnumav1)

---

## Overview

Rahnuma helps riders plan trips across Islamabad and Rawalpindi. Search for stops, pick points on the map, or browse a route’s stops, fares, and timetable.

The public catalogue covers **35 routes** across Metrobus, Islamabad/CDA, and Rawalpindi Electric Bus services.

## Problem Statement

A bus trip can involve several routes, separate boarding points, and a walk between them. Stop names, route maps, fares, and schedules often come from different sources. Rahnuma brings that information together so riders can see where to board, where to transfer, and how to finish the trip.

## Target Users

- Daily commuters, students, and office workers
- Residents exploring unfamiliar routes
- Visitors and first-time Metrobus riders

## Features

### Journey Planner

- Search by stop name or alias, or pick a start and destination on the map.
- Compare up to three distinct bus options by shortest estimated distance, fewest transfers, and an alternative. Walking distance breaks ties for fewest transfers.
- See where to change buses and follow mapped walking paths when the routing service can verify them.
- Reopen your last journey or access saved journeys and places from the Journey tab.

### Routes and Timetables

- Browse Metrobus, Islamabad/CDA, and Rawalpindi Electric Bus as separate groups.
- Open a route for directions, ordered stops, fares, service hours, timetables, and maps where data is available.

### Maps

- See the selected route or journey highlighted on the interactive map.
- Open the official CDA Islamabad transit map from the Map tab.

### AI Assistant

Ask questions such as “How do I get to Faiz Ahmad Faiz?” or “Which bus serves this stop?” The Assistant uses Groq for conversational answers and web search. Rahnuma’s dataset supplies the transit context.

## Technologies Used

| Area | Technology |
| --- | --- |
| Frontend | React, TypeScript, Vite |
| Map and walking | Leaflet, OpenStreetMap, Valhalla, OSRM pedestrian fallback |
| Assistant | Groq via the server-side `/api/assistant` endpoint |
| Transit data | PakBus downloads and a versioned JSON dataset |
| Hosting | Vercel supports the frontend and Assistant endpoint |

## Preview

![Rahnuma transit planner for Islamabad and Rawalpindi](public/og-preview.png)

## How It Works

1. Select your origin and destination.
2. Rahnuma searches the ordered stops on eligible public routes and checks possible transfers.
3. Walking legs appear when a pedestrian routing service can verify a path. If a required walk can’t be verified, Rahnuma can link to Google Maps for a separate check.
4. Choose an option to see the bus legs, transfer stops, and available walking directions on the map.

## Running Locally

```bash
git clone https://github.com/mabdullahamjad/Rahnuma.git
cd Rahnuma
npm ci
npm run dev
```

Open [localhost:5173](http://localhost:5173). The planner uses the dataset included in the repository. To enable the optional Assistant, copy `.env.example` to `.env.local` and set `GROQ_API_KEY`. Keep that key in the server environment when hosting.

## Project Structure

```text
api/              Assistant server handler
public/           Branding, fonts, and runtime transit data
scripts/          Feed download, normalization, and validation
src/              Journey planner, route pages, maps, and Assistant UI
tests/            Transit data and journey planner checks
reports/          PakBus import notes
```

## Transit Data

The public catalogue includes 4 Metrobus, 24 Islamabad/CDA, and 7 Rawalpindi Electric Bus routes. Another 104 routes remain in the dataset for reference, including 88 unverified wagon and local services. The public planner, autocomplete, and route directory use the eligible public routes.

The app reads [`public/data/transit.json`](public/data/transit.json). Run `npm run transit:update` to fetch the [PakBus published feeds](https://pakbus.app/data), verify the advertised checksums, and validate the refreshed dataset. The update preserves the frozen public catalogue. The [import report](reports/pakbus_import.md) describes coverage and retained records. Missing fares, schedules, and shapes remain unavailable.

## Testing

```bash
npm test
npm run typecheck
npm run lint
npm run build
```

## Author

**Muhammad Abdullah Amjad**

Computer Games Development Student, Air University Islamabad

[GitHub](https://github.com/mabdullahamjad)

## Acknowledgements

Thanks to PakBus for its published transit downloads, OpenStreetMap contributors for the map data, the Capital Development Authority for its official transit map, and Hamza for his help with the project.
