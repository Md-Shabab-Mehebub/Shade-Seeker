# Shade Seeker

**Walk, bike & park in the shade.**

Shade Seeker is a zero-API-key, interactive web app and installable iOS/mobile PWA that helps walkers, cyclists, and drivers beat the heat using real-time **building and tree shadows**.

**Live App:** [https://shade-seeker.vercel.app](https://shade-seeker.vercel.app)

![Built with Google Gemini](https://img.shields.io/badge/Built%20with-Google%20Gemini%20(Antigravity)-4285F4?logo=googlegemini&logoColor=white)

### Scan to Open on Your Phone
![Shade Seeker QR Code](https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=https%3A%2F%2Fshade-seeker.vercel.app)

## Features

- **Coolest Route & Side-of-Road Guidance:** Compares the left and right sidewalks of every street and routes you along the shadiest path (`Coolest`, `Balanced`, `Fastest`).
- **Real Satellite Tree Canopy:** Uses **Meta/WRI 1m global Canopy Height** data across the entire route corridor via `/api/canopy-grid`.
- **3D Buildings & Elevation:** Combines **OpenFreeMap** 3D buildings/roads, **USGS 3DEP 1m LiDAR** elevation data (`/api/lidar-grid`), and **Open-Meteo** live solar radiation & UV index.
- **Bike-Friendly Mode:** Prefers quiet residential streets, living streets, and bike paths while respecting one-way rules.
- **Shaded Parking Finder (`Park`):** Suggests nearby on-street parking spots that are **shaded now** or **will enter shade soon and stay shaded** across your stay window (`30m` / `1h` / `2h` / `4h` / `Rest of day`).
- **Voice-Guided Turn-by-Turn Navigation:** Spoken turn cues via the browser Web Speech API with a mute/unmute toggle.
- **Satellite Basemap Toggle:** Switch between `Street`, `Sat` (Esri World Imagery), `Light`, and `Dark` maps.
- **Installable PWA:** Open in Safari on iPhone → **Share → Add to Home Screen**.

## Local Development

```bash
npm install
npm run dev
```

## Build

```bash
npm run build
```

## Open Data Attributions

- Map tiles & buildings: [OpenFreeMap](https://openfreemap.org) / [OpenStreetMap](https://www.openstreetmap.org/copyright)
- 1m Tree Canopy Height: Meta / WRI (CC BY 4.0)
- Elevation (US): USGS 3DEP (Public Domain)
- Satellite Imagery: Esri World Imagery
- Weather & Solar Radiation: [Open-Meteo](https://open-meteo.com)
- Geocoding: [Photon](https://photon.komoot.io) & [Nominatim](https://nominatim.openstreetmap.org)

## Acknowledgments

Built with assistance from **Google Gemini** via **Antigravity**.

## License

This project is licensed under the [MIT License](LICENSE).
