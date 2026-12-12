// Verified mappings override numbering estimates used for filtering and personal ranking.
// Estimates never populate the transfer planner's verified room.floor field.
export function floorInfo(room, config) {
  if(room.requiresReservation&&room.floor)return {key:String(room.floor),inferred:false};
  const mapped = config.room_floors?.[room.building]?.[room.room];
  if (mapped !== undefined && mapped !== null && String(mapped).trim()) {
    return {key: String(mapped), inferred: false};
  }
  // Current source uses 101…530 and C108/C209/C307, not arbitrary identifiers.
  const pattern = room.building === '国关' ? /^C([1-9])\d{2}$/ : /^([1-9])\d{2}$/;
  const match = String(room.room).match(pattern);
  return match ? {key: match[1], inferred: true} : {key: 'unknown', inferred: false};
}

export function floorOptions(rooms, config) {
  const keys = [...new Set(rooms.map(room => floorInfo(room, config).key))];
  return keys.sort((a, b) => a === b ? 0 : a === 'unknown' ? 1 : b === 'unknown' ? -1 : a.localeCompare(b, 'zh-CN', {numeric: true}));
}

export const floorLabel = key => key === 'unknown' ? '楼层待核实' : `${key}层`;
