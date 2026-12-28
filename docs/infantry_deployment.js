// 攻方取队伍初始出生坐标，守方沿用开场角色阵列。重合坐标仅渲染一次。
export function openingView(data, camp) {
  const groups = [];
  function add(points, color, title) {
    if (!points.length) return;
    groups.push({points, color, label:title + ' · ' + points.length + ' 处',
      center:[0,1,2].map(i => points.reduce((sum,p) => sum+p[i],0)/points.length)});
  }
  if (camp !== 'defend') add((data.attack || []).map(s => s.p), 0x2ecc71, '攻方初始');
  if (camp !== 'attack') {
    for (const group of data.groups) {
      add(group.slots.map(i => data.opening[i].p), 0xe74c3c, '守方开场');
    }
  }
  return groups;
}

// 常规候选用于评分。保底和备用组单独绘制，避免混入评分或重复画常规区域。
export function infantryView(ctx, data, parts, campFilter, groupIndex) {
  const {spawnData, deployData, captureAnchorLabel, objectiveStage, spawnStageVisible,
    activePhaseSrc, regularOnly, regularPhaseSrc, campVisible} = ctx;
  const extras = [], hubPoints = new Map(), objectives = [];
  const counts = {inner:0, outer:0, base:0, guaranteed:0, alternate:0};
  const predict = parts.has('inner') || parts.has('outer');
  for (const hub of deployData?.hubs || []) {
    const pts = parts.has('base') && !hub.disableFootSoldier && hub.camp ? hub.spawnAreas || [] : [];
    hubPoints.set(hub.name, pts);
    if (spawnStageVisible(null, hub.stage) && campVisible(hub.camp)) counts.base += pts.length;
  }
  for (const ob of spawnData?.objectives || []) {
    const src = captureAnchorLabel(ob.name) || ob.label;
    if (activePhaseSrc && !activePhaseSrc.has(src)) continue;
    if (regularOnly && regularPhaseSrc && !regularPhaseSrc.has(src)) continue;
    if (!spawnStageVisible(src, objectiveStage(src))) continue;
    const special = data?.special[ob.name];
    const sources = [ob.flagPos || ob.pos];
    const spawns = {}, drawn = new Set();
    if (predict) {
      for (const [key, rows] of Object.entries(ob.spawns || {})) {
        const side = key.startsWith('Camp1') ? 'defend' : 'attack';
        const ring = key.includes('Inner') ? 'inner' : 'outer';
        if (!parts.has(ring)) continue;
        spawns[key] = rows;
        if (campVisible(side)) {
          counts[ring] += spawns[key].length;
          for (const p of spawns[key]) drawn.add(p.join(','));
        }
      }
      objectives.push({...ob, spawns});
    }
    function addExtra(rows, color, part) {
      const points = [];
      for (const p of rows) {
        const key = p.join(',');
        if (drawn.has(key)) continue;
        drawn.add(key);
        points.push(p);
      }
      counts[part] += points.length;
      if (points.length) extras.push({points, sources, color});
    }
    if (parts.has('guaranteed') && campFilter === 'both' && special?.guaranteed) {
      addExtra(special.guaranteed, 0xffbf55, 'guaranteed');
    }
    if (parts.has('alternate')) {
      for (const [key, groups] of Object.entries(special?.alternate || {})) {
        const side = key.startsWith('Camp1') ? 'defend' : 'attack';
        if (campVisible(side)) addExtra(groups[groupIndex] || [], side === 'attack' ? 0x2ecc71 : 0xe74c3c, 'alternate');
      }
    }
  }
  return {objectives, hubPoints, extras, counts, predict, showBases:parts.has('base')};
}
