import test from 'node:test';
import assert from 'node:assert/strict';
import {locations,distanceMeters,validatePosition,rankBuildings,formatDistance} from '../site/dist/geo.mjs';

test('distance uses meters and is symmetric',()=>{
 assert.equal(distanceMeters(locations['一教'],locations['一教']),0);
 const d=distanceMeters({latitude:0,longitude:0},{latitude:0,longitude:1});
 assert(Math.abs(d-111195)<1);
 assert.equal(distanceMeters(locations['二教'],locations['四教']),distanceMeters(locations['四教'],locations['二教']));
});
test('all ten buildings have traceable WGS84 coordinates within Yanyuan',()=>{
 assert.equal(Object.keys(locations).length,10);
 for(const c of Object.values(locations)){
  assert(c.latitude>39.985&&c.latitude<39.998&&c.longitude>116.299&&c.longitude<116.310);
  assert.match(c.source,/^https:\/\/www.openstreetmap.org\/way\/\d+$/);
 }
 // Avoid confusing the philosophy department's office with the classroom building.
 assert(locations['哲学'].latitude<locations['一教'].latitude);
});
test('recommend nearest eligible building and keep unknown coordinates last',()=>{
 const ranked=rankBuildings(['一教','二教','三教','未标注'],locations['二教'],{'一教':3,'二教':0,'三教':2});
 assert.equal(ranked[0].building,'二教');
 assert.equal(ranked.filter(r=>r.count&&r.distance!==null)[0].building,'三教');
 assert.equal(ranked.at(-1).distance,null);
});
test('bad or imprecise positions do not produce recommendations',()=>{
 for(const coords of [{latitude:NaN,longitude:116,accuracy:5},{latitude:91,longitude:116,accuracy:5},{latitude:39,longitude:181,accuracy:5},{latitude:39,longitude:116,accuracy:-1},{latitude:39,longitude:116,accuracy:1000}]) assert.throws(()=>validatePosition(coords));
 assert.deepEqual(validatePosition({...locations['一教'],accuracy:20}),{latitude:locations['一教'].latitude,longitude:locations['一教'].longitude,accuracy:20});
 assert.equal(formatDistance(0),'10 米');assert.equal(formatDistance(256),'260 米');assert.equal(formatDistance(1300),'1.3 公里');
});
