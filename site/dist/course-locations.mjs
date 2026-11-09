import {locations} from './locations.mjs';

// WGS84 venue centers, OpenStreetMap contributors (ODbL). Retrieved 2026-11-09.
// Sources and geometry: research/sports-venue-locations-osm.json.
// These are course locations only, never public classroom inventory.
export const sportsLocations = {
  "邱德拔": {
    "latitude": 39.9873556,
    "longitude": 116.3090668,
    "full_name": "邱德拔体育馆",
    "source": "https://www.openstreetmap.org/way/33457546"
  },
  "五四体育场": {
    "latitude": 39.986313,
    "longitude": 116.3071167,
    "full_name": "五四体育场",
    "source": "https://www.openstreetmap.org/way/783033430"
  },
  "第一体育馆": {
    "latitude": 39.9939722,
    "longitude": 116.3054538,
    "full_name": "第一体育馆",
    "source": "https://www.openstreetmap.org/way/240832226"
  },
  "第二体育馆": {
    "latitude": 39.9894768,
    "longitude": 116.3021076,
    "full_name": "第二体育馆",
    "source": "https://www.openstreetmap.org/way/226703041"
  }
};

export const courseLocations = {...locations, ...sportsLocations};
export const isSportsLocation = name => Object.hasOwn(sportsLocations,name);
