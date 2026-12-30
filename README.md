<div align="center">

# Rahnuma Pakistan

*Public transport navigation for Islamabad & Rawalpindi*

</div>

<p align="center">
  <img src="https://github.com/user-attachments/assets/fd0e2a87-98ac-4420-a5e3-87d4b8588045" alt="Rahnuma Pakistan transit planner banner" width="50%" />
</p>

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

<img width="1920" height="1080" alt="0146" src="https://github.com/user-attachments/assets/b0c90eef-f84f-404b-bc78-9046fa565db8" />

## How It Works

1. Select your origin and destination.
2. Rahnuma searches the ordered stops on eligible public routes and checks possible transfers.
3. Walking legs appear when a pedestrian routing service can verify a path. If a required walk can’t be verified, Rahnuma can link to Google Maps for a separate check.
4. Choose an option to see the bus legs, transfer stops, and available walking directions on the map.

## Author

**Muhammad Abdullah Amjad**

Computer Games Development Student, Air University Islamabad

[GitHub](https://github.com/mabdullahamjad)

## Acknowledgements

Thanks to PakBus for its published transit downloads, OpenStreetMap contributors for the map data, the Capital Development Authority for its official transit map, and Hamza for his help with the project.
