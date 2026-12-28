/* 重生信标。沿用方案中的 squadMarks 数据格式，独立于分队路径与站位。 */
export function createBeacons({ THREE, colors, addIcon, onSelect, onChange }) {
  const $ = id => document.getElementById(id);
  const teams = Object.keys(colors);
  const group = new THREE.Group();
  group.name = 'beaconMarks';
  const points = [];
  const tinted = new Map();
  const texture = new THREE.TextureLoader().load('./data/squad_icons/Beacon.png', buildIcons);
  const css = t => '#' + colors[t].toString(16).padStart(6,'0');
  let selected = null, team = teams[0];
  function buildIcons() {
    const img = texture.image;
    for (const t of teams) {
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img,0,0);
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = css(t);
      ctx.fillRect(0,0,img.width,img.height);
      ctx.globalCompositeOperation = 'destination-in';
      ctx.drawImage(img,0,0);
      tinted.set(t,canvas);
    }
  }
  function draw(ctx,toX,toY,size) {
    ctx.save();
    ctx.shadowColor = '#060b12';
    ctx.shadowBlur = size * .09;
    for (const m of points) {
      const icon = tinted.get(m.team);
      if (!icon) continue;
      const x = toX(m.p.x,m.p.z), y = toY(m.p.x,m.p.z);
      ctx.drawImage(icon,x-size/2,y-size/2,size,size);
    }
    ctx.restore();
  }
  function button(parent,label,action) {
    const el = document.createElement('button');
    el.type = 'button';
    el.title = label;
    el.setAttribute('aria-label',label);
    el.onclick = action;
    parent.append(el);
    return el;
  }
  for (const id of ['beaconTeams','mmBeaconTeams']) {
    for (const t of teams) {
      const b = button($(id), t+'队重生信标', () => onSelect(selected === t ? null : t));
      b.dataset.beacon = t;
      b.style.color = css(t);
      if (id === 'beaconTeams') b.append(document.createElement('i'));
      b.append(id === 'beaconTeams' ? t+'队' : t);
    }
  }
  function update() {
    for (const b of document.querySelectorAll('button[data-beacon]')) {
      b.setAttribute('aria-pressed', b.dataset.beacon === selected);
    }
    $('beaconCount').textContent = '已放置 '+points.length+' 枚';
    $('beaconStatus').textContent = selected ? selected+'队 · 点击地图放置信标，再次点击队名退出。' : '选择队伍，点击场景或 M 键地图放置信标。';
    const empty = !points.some(m => m.team === team);
    $('beaconUndo').textContent = $('mmBeaconUndo').textContent = '撤销'+team+'队上一枚';
    $('beaconClearTeam').textContent = '清除'+team+'队信标';
    $('beaconUndo').disabled = $('mmBeaconUndo').disabled = $('beaconClearTeam').disabled = empty;
    $('beaconClearAll').disabled = !points.length;
  }
  function rebuild() {
    for (const child of group.children) {
      if (!child.isSprite) child.geometry?.dispose();
      child.material.dispose();
    }
    group.clear();
    $('beaconList').replaceChildren();
    const counts = {};
    points.forEach(({team:t,p},i) => {
      const sprite = addIcon(group,p,texture,colors[t]);
      counts[t] = (counts[t] || 0) + 1;
      const label = t+'队信标 '+counts[t];
      const b = button($('beaconList'), '移除'+label, () => { points.splice(i,1); commit(); });
      b.style.color = css(t);
      b.style.gridColumn = teams.indexOf(t) + 1;
      b.style.gridRow = counts[t];
      b.textContent = t+'队 '+counts[t]+' ×';
      b.onmouseenter = () => sprite.material.color.set(0xffffff);
      b.onmouseleave = () => sprite.material.color.set(colors[t]);
    });
    update();
  }
  function commit() {
    rebuild();
    onChange();
  }
  $('beaconUndo').onclick = $('mmBeaconUndo').onclick = () => {
    const index = points.findLastIndex(m => m.team === team);
    if (index >= 0) { points.splice(index,1); commit(); }
  };
  $('beaconClearTeam').onclick = () => {
    for (let i = points.length-1; i >= 0; i--) if (points[i].team === team) points.splice(i,1);
    commit();
  };
  $('beaconClearAll').onclick = () => {
    if (!confirm('清除当前阶段全部 '+points.length+' 枚重生信标？')) return;
    points.length = 0;
    commit();
  };
  function restore(rows) {
    points.length = 0;
    if (Array.isArray(rows)) for (const row of rows) {
      if (!Array.isArray(row) || row.length !== 5) continue;
      const [t,id,x,y,z] = row;
      if (id !== 'Beacon' || !teams.includes(t) || ![x,y,z].every(Number.isFinite)) continue;
      points.push({team:t,p:new THREE.Vector3(x,y,z)});
    }
    rebuild();
  }
  update();
  return {
    group, points, draw, restore,
    get active() { return !!selected; },
    name: () => team + '队 · 重生信标',
    select(t) {
      selected = t;
      if (t) team = t;
      update();
    },
    place(p) {
      if (!selected || !p) return;
      points.push({team:selected,p:p.clone()});
      commit();
    },
    serialize: () => points.map(m => [m.team,'Beacon',...m.p.toArray().map(v => +v.toFixed(2))]),
    async ready() {
      if (points.length && !tinted.size) {
        await texture.image.decode();
        if (!tinted.size) buildIcons();
      }
    },
  };
}
