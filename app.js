// IEM Resonance Finder & PEQ Tuner - Core Application Logic

// Initialize the offline context for canvas curve calculations on page load
const calcCtx = new (window.OfflineAudioContext || window.webkitAudioContext)(1, 1, 48000);

// Application State
let activeFreq = 1000.0;
let isPlaying = false;
let eqBypassed = false;
let sweepSpeed = 3; // 1 (Slowest) to 5 (Fastest)
let filters = [];
let activeFilterId = null;
let filterIdCounter = 1;
const keysPressed = {};

// Audio Context Variables
let audioCtx = null;
let oscillatorNode = null;
let masterGain = null;

// Color Palette for filters
const filterColors = [
  '#00f2fe', // Electric Cyan
  '#b180ff', // Cyber Purple
  '#ff9100', // Neon Orange
  '#00e676', // Acid Green
  '#ff5252', // Coral Red
  '#ff007f', // hot Pink
  '#ffe600', // Neon Yellow
  '#00e5ff'  // Turquoise
];

// Frequencies array for response curve calculations (300 points, logarithmic spacing)
const frequencies = new Float32Array(300);
for (let i = 0; i < 300; i++) {
  frequencies[i] = 20 * Math.pow(1000, i / 299);
}

// DOM Elements
const currentFreqDisplay = document.getElementById('currentFreqDisplay');
const togglePlayBtn = document.getElementById('togglePlayBtn');
const bypassEqBtn = document.getElementById('bypassEqBtn');
const volumeSlider = document.getElementById('volumeSlider');
const volumeVal = document.getElementById('volumeVal');
const speedSlider = document.getElementById('speedSlider');
const speedVal = document.getElementById('speedVal');
const audioIndicator = document.getElementById('audioIndicator');
const canvas = document.getElementById('eqChart');
const ctx = canvas.getContext('2d');
const filtersTableBody = document.getElementById('filtersTableBody');
const clearFiltersBtn = document.getElementById('clearFiltersBtn');
const apoConfigOutput = document.getElementById('apoConfigOutput');
const copyApoBtn = document.getElementById('copyApoBtn');
const exportJsonBtn = document.getElementById('exportJsonBtn');

// ----------------------------------------------------
// 1. Audio Engine Initialization & Controls
// ----------------------------------------------------

function initAudio() {
  if (audioCtx) return;
  
  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  
  // Create nodes
  oscillatorNode = audioCtx.createOscillator();
  oscillatorNode.type = 'sine';
  oscillatorNode.frequency.value = activeFreq;
  
  masterGain = audioCtx.createGain();
  masterGain.gain.value = 0; // Start muted
  
  // Rebuild filter chain routing
  rebuildAudioGraph();
  
  // Connect master gain to output destination
  masterGain.connect(audioCtx.destination);
  
  // Start oscillator
  oscillatorNode.start();
  
  updateAudioIndicator();
}

function updateAudioIndicator() {
  if (isPlaying) {
    audioIndicator.classList.add('active');
    audioIndicator.querySelector('.indicator-text').innerText = 'Audio Engine Active';
  } else {
    audioIndicator.classList.remove('active');
    audioIndicator.querySelector('.indicator-text').innerText = 'Audio Engine Paused';
  }
}

function rebuildAudioGraph() {
  if (!audioCtx || !oscillatorNode) return;
  
  // Disconnect oscillator and all current filter connections
  oscillatorNode.disconnect();
  filters.forEach(f => {
    if (f.audioNode) {
      f.audioNode.disconnect();
      f.audioNode = null;
    }
  });
  
  let prevNode = oscillatorNode;
  
  // Build serial filter chain for active filters
  filters.forEach(f => {
    if (f.bypassed || eqBypassed) return; // Skip if filter is bypassed or global EQ bypass is on
    
    const node = audioCtx.createBiquadFilter();
    node.type = 'peaking';
    node.frequency.value = f.freq;
    node.Q.value = f.q;
    node.gain.value = f.gain;
    
    f.audioNode = node;
    prevNode.connect(node);
    prevNode = node;
  });
  
  // Connect the last node in the chain to the master gain node
  prevNode.connect(masterGain);
}

function getSafeVolume() {
  // Scaling factor: 0.08 max gain to protect sensitive IEM setups
  const pct = parseInt(volumeSlider.value) / 100;
  return 0.08 * pct;
}

function togglePlay() {
  if (!audioCtx) {
    initAudio();
  }
  
  if (audioCtx.state === 'suspended') {
    audioCtx.resume();
  }
  
  if (isPlaying) {
    // Fade out to avoid clicks
    masterGain.gain.setTargetAtTime(0, audioCtx.currentTime, 0.015);
    isPlaying = false;
    togglePlayBtn.innerHTML = '<i data-lucide="play" class="btn-icon"></i><span class="btn-text">Start Tone</span>';
  } else {
    // Fade in to target volume
    const targetVol = getSafeVolume();
    masterGain.gain.setTargetAtTime(targetVol, audioCtx.currentTime, 0.015);
    isPlaying = true;
    togglePlayBtn.innerHTML = '<i data-lucide="pause" class="btn-icon"></i><span class="btn-text">Stop Tone</span>';
  }
  
  lucide.createIcons();
  updateAudioIndicator();
}

// ----------------------------------------------------
// 2. Filter Operations
// ----------------------------------------------------

function createFilter(freq, gain, q) {
  const color = filterColors[(filterIdCounter - 1) % filterColors.length];
  const newFilter = {
    id: filterIdCounter++,
    freq: Math.round(freq * 10) / 10,
    gain: Math.round(gain * 10) / 10,
    q: q,
    bypassed: false,
    color: color,
    audioNode: null
  };
  
  filters.push(newFilter);
  rebuildAudioGraph();
  return newFilter;
}

function findNearbyFilter() {
  let closestFilter = null;
  let minDistance = Infinity;
  const thresholdOctaves = 0.15; // Proximity threshold (~1/6th octave)
  
  filters.forEach(f => {
    const dist = Math.abs(Math.log2(f.freq / activeFreq));
    if (dist < thresholdOctaves && dist < minDistance) {
      minDistance = dist;
      closestFilter = f;
    }
  });
  
  return closestFilter;
}

function adjustGain(amount) {
  let filter = findNearbyFilter();
  
  if (!filter) {
    // Create new filter with gain starting at 0, which we then adjust
    filter = createFilter(activeFreq, 0, 2.5);
  }
  
  activeFilterId = filter.id;
  
  // Modify filter gain and update
  filter.gain = Math.round((filter.gain + amount) * 10) / 10;
  filter.gain = Math.max(-20, Math.min(20, filter.gain));
  
  // Update live audio node directly (smooth value changes)
  if (filter.audioNode) {
    filter.audioNode.gain.setValueAtTime(filter.gain, audioCtx ? audioCtx.currentTime : 0);
  }
  
  updateFiltersTable();
  drawChart();
  updateApoExport();
}

function adjustQ(factor) {
  if (activeFilterId === null) return;
  
  const filter = filters.find(f => f.id === activeFilterId);
  if (!filter) return;
  
  filter.q = Math.round((filter.q * factor) * 100) / 100;
  filter.q = Math.max(0.1, Math.min(40, filter.q));
  
  if (filter.audioNode) {
    filter.audioNode.Q.setValueAtTime(filter.q, audioCtx ? audioCtx.currentTime : 0);
  }
  
  updateFiltersTable();
  drawChart();
  updateApoExport();
}

function deleteFilter(id) {
  filters = filters.filter(f => f.id !== id);
  if (activeFilterId === id) {
    activeFilterId = null;
  }
  
  rebuildAudioGraph();
  updateFiltersTable();
  drawChart();
  updateApoExport();
}

function updateActiveFilterSelection() {
  const nearby = findNearbyFilter();
  if (nearby) {
    activeFilterId = nearby.id;
  } else {
    activeFilterId = null;
  }
}

// ----------------------------------------------------
// 3. Frequency Response Calculations & Plotting
// ----------------------------------------------------

function getPEQResponse() {
  const totalGains = new Float32Array(300);
  totalGains.fill(0);
  
  const individualResponses = {};
  
  // We construct a temporary peaking filter node using the offline context
  const dummyFilter = calcCtx.createBiquadFilter();
  dummyFilter.type = 'peaking';
  
  const magResponse = new Float32Array(300);
  const phaseResponse = new Float32Array(300);
  
  filters.forEach(f => {
    individualResponses[f.id] = new Float32Array(300);
    
    if (f.bypassed || eqBypassed) return;
    
    dummyFilter.frequency.value = f.freq;
    dummyFilter.Q.value = f.q;
    dummyFilter.gain.value = f.gain;
    
    dummyFilter.getFrequencyResponse(frequencies, magResponse, phaseResponse);
    
    for (let j = 0; j < 300; j++) {
      const db = 20 * Math.log10(Math.max(1e-5, magResponse[j]));
      individualResponses[f.id][j] = db;
      totalGains[j] += db;
    }
  });
  
  return { totalGains, individualResponses };
}

function getCombinedGainAt(freq) {
  if (filters.length === 0 || eqBypassed) return 0;
  
  const dummyFilter = calcCtx.createBiquadFilter();
  dummyFilter.type = 'peaking';
  
  const singleFreq = new Float32Array([freq]);
  const magResponse = new Float32Array(1);
  const phaseResponse = new Float32Array(1);
  
  let total = 0;
  filters.forEach(f => {
    if (f.bypassed || eqBypassed) return;
    dummyFilter.frequency.value = f.freq;
    dummyFilter.Q.value = f.q;
    dummyFilter.gain.value = f.gain;
    dummyFilter.getFrequencyResponse(singleFreq, magResponse, phaseResponse);
    total += 20 * Math.log10(Math.max(1e-5, magResponse[0]));
  });
  
  return total;
}

// Chart Coordinate Helpers
const padLeft = 45;
const padRight = 15;
const padTop = 20;
const padBottom = 30;

function getX(freq, width) {
  const logMin = Math.log10(20);
  const logMax = Math.log10(20000);
  const pct = (Math.log10(freq) - logMin) / (logMax - logMin);
  return padLeft + pct * (width - padLeft - padRight);
}

function getY(gainDb, height) {
  const minDb = -20;
  const maxDb = 20;
  const pct = (gainDb - minDb) / (maxDb - minDb);
  return height - padBottom - pct * (height - padTop - padBottom);
}

function getFreqFromX(x, width) {
  const logMin = Math.log10(20);
  const logMax = Math.log10(20000);
  const pct = (x - padLeft) / (width - padLeft - padRight);
  return Math.pow(10, logMin + pct * (logMax - logMin));
}

function drawChart() {
  const width = canvas.width / window.devicePixelRatio;
  const height = canvas.height / window.devicePixelRatio;
  
  // Reset transform and clear
  ctx.setTransform(window.devicePixelRatio, 0, 0, window.devicePixelRatio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  
  // Get EQ curves data
  const { totalGains, individualResponses } = getPEQResponse();
  
  // 1. Draw Grid Background
  ctx.fillStyle = '#0b0f19';
  ctx.fillRect(0, 0, width, height);
  
  // 2. Draw Horizontal Gain Gridlines (-20dB to 20dB)
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.font = '10px Inter';
  
  for (let db = -20; db <= 20; db += 5) {
    const y = getY(db, height);
    
    ctx.beginPath();
    ctx.moveTo(padLeft, y);
    ctx.lineTo(width - padRight, y);
    
    if (db === 0) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.lineWidth = 1.5;
    } else {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.04)';
      ctx.lineWidth = 1;
    }
    ctx.stroke();
    
    // Gain label
    ctx.fillStyle = 'rgba(255, 255, 255, 0.4)';
    ctx.fillText(`${db > 0 ? '+' : ''}${db}dB`, padLeft - 8, y);
  }
  
  // 3. Draw Vertical Frequency Gridlines (Logarithmic)
  const freqGrid = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  
  freqGrid.forEach(f => {
    const x = getX(f, width);
    
    ctx.beginPath();
    ctx.moveTo(x, padTop);
    ctx.lineTo(x, height - padBottom);
    
    // Accent lines for major units
    if (f === 100 || f === 1000 || f === 10000) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
    } else {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.04)';
    }
    ctx.stroke();
    
    // Label formatting (e.g. 1k, 10k)
    let label = f.toString();
    if (f >= 1000) {
      label = (f / 1000) + 'k';
    }
    
    ctx.fillStyle = 'rgba(255, 255, 255, 0.4)';
    ctx.fillText(label, x, height - padBottom + 8);
  });
  
  // 4. Draw Individual Filter Response Curves
  filters.forEach(f => {
    if (f.bypassed || eqBypassed) return;
    
    const dbValues = individualResponses[f.id];
    ctx.beginPath();
    for (let i = 0; i < 300; i++) {
      const x = getX(frequencies[i], width);
      const y = getY(dbValues[i], height);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    
    ctx.strokeStyle = f.color;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 4]); // Dashed line for individual bands
    ctx.stroke();
    ctx.setLineDash([]); // Reset
    
    // Draw Band Center Dot & Label
    const dotX = getX(f.freq, width);
    const dotY = getY(f.gain, height);
    
    // Highlight if selected/active
    const isActive = (f.id === activeFilterId);
    
    ctx.beginPath();
    ctx.arc(dotX, dotY, isActive ? 8 : 6, 0, Math.PI * 2);
    ctx.fillStyle = f.color;
    ctx.shadowBlur = isActive ? 12 : 0;
    ctx.shadowColor = f.color;
    ctx.fill();
    ctx.shadowBlur = 0; // Reset
    
    ctx.fillStyle = '#000000';
    ctx.font = 'bold 9px Inter';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    
    // Find index of filter to label band number
    const bandIdx = filters.findIndex(item => item.id === f.id) + 1;
    ctx.fillText(bandIdx.toString(), dotX, dotY);
  });
  
  // 5. Draw Combined Transfer Curve (Solid bold line)
  ctx.beginPath();
  for (let i = 0; i < 300; i++) {
    const x = getX(frequencies[i], width);
    const y = getY(totalGains[i], height);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  
  // Curve glow effect
  ctx.strokeStyle = '#00f2fe';
  ctx.lineWidth = 3.5;
  ctx.shadowBlur = 10;
  ctx.shadowColor = 'rgba(0, 242, 254, 0.4)';
  ctx.stroke();
  ctx.shadowBlur = 0; // Reset
  
  // Draw Subtle Glow Gradient under combined curve down to 0dB line
  ctx.beginPath();
  ctx.moveTo(getX(20, width), getY(0, height));
  for (let i = 0; i < 300; i++) {
    ctx.lineTo(getX(frequencies[i], width), getY(totalGains[i], height));
  }
  ctx.lineTo(getX(20000, width), getY(0, height));
  ctx.closePath();
  
  const fillGrad = ctx.createLinearGradient(0, padTop, 0, height - padBottom);
  fillGrad.addColorStop(0, 'rgba(0, 242, 254, 0.12)');
  fillGrad.addColorStop(1, 'rgba(0, 242, 254, 0.0)');
  ctx.fillStyle = fillGrad;
  ctx.fill();
  
  // 6. Draw Vertical Cursor for current sweep tone
  const cursorX = getX(activeFreq, width);
  ctx.beginPath();
  ctx.moveTo(cursorX, padTop);
  ctx.lineTo(cursorX, height - padBottom);
  ctx.strokeStyle = 'rgba(255, 145, 0, 0.6)';
  ctx.lineWidth = 1.5;
  ctx.setLineDash([2, 2]);
  ctx.stroke();
  ctx.setLineDash([]); // Reset
  
  // Draw marker at the intersection of the sweep line and combined EQ curve
  const currentGain = getCombinedGainAt(activeFreq);
  const cursorY = getY(currentGain, height);
  
  ctx.beginPath();
  ctx.arc(cursorX, cursorY, 5, 0, Math.PI * 2);
  ctx.fillStyle = '#ff9100';
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.5;
  ctx.shadowBlur = 12;
  ctx.shadowColor = '#ff9100';
  ctx.fill();
  ctx.stroke();
  ctx.shadowBlur = 0; // Reset
  
  // Floating cursor value
  ctx.fillStyle = '#ff9100';
  ctx.font = 'bold 10px Orbitron';
  ctx.textAlign = activeFreq > 5000 ? 'right' : 'left';
  ctx.textBaseline = 'bottom';
  ctx.fillText(`${activeFreq.toFixed(1)} Hz`, activeFreq > 5000 ? cursorX - 8 : cursorX + 8, padTop + 14);
}

// ----------------------------------------------------
// 4. UI / Table Sync and Rendering
// ----------------------------------------------------

function updateFrequencyDisplay() {
  currentFreqDisplay.innerText = activeFreq.toFixed(1);
}

function updateFiltersTable() {
  if (filters.length === 0) {
    filtersTableBody.innerHTML = `
      <tr class="empty-state-row">
        <td colspan="6" class="table-empty-state">
          <i data-lucide="info" class="empty-icon"></i>
          <p>No filters active. Hold Left/Right to find a resonance, then press Up/Down to create a filter.</p>
        </td>
      </tr>
    `;
    lucide.createIcons();
    return;
  }
  
  filtersTableBody.innerHTML = '';
  
  filters.forEach((f, idx) => {
    const isSelected = (f.id === activeFilterId);
    const tr = document.createElement('tr');
    if (isSelected) {
      tr.className = 'active-filter-row';
    }
    
    tr.innerHTML = `
      <td>
        <span class="band-badge" style="background-color: ${f.color}">${idx + 1}</span>
      </td>
      <td>
        <input type="number" class="table-input table-input-freq" data-id="${f.id}" data-type="freq" value="${f.freq}" min="20" max="20000" step="1">
      </td>
      <td>
        <input type="number" class="table-input" data-id="${f.id}" data-type="gain" value="${f.gain.toFixed(1)}" min="-20" max="20000" step="0.1">
      </td>
      <td>
        <input type="number" class="table-input" data-id="${f.id}" data-type="q" value="${f.q.toFixed(2)}" min="0.1" max="40" step="0.05">
      </td>
      <td>
        <div class="checkbox-container">
          <input type="checkbox" class="custom-checkbox filter-bypass-check" data-id="${f.id}" ${f.bypassed ? 'checked' : ''}>
        </div>
      </td>
      <td>
        <button class="btn-delete-row delete-filter-btn" data-id="${f.id}" title="Delete filter">
          <i data-lucide="trash-2"></i>
        </button>
      </td>
    `;
    
    // Add row click listener to select/focus filter (except when interacting with inputs/buttons)
    tr.addEventListener('click', (e) => {
      if (e.target.tagName !== 'INPUT' && !e.target.closest('button')) {
        activeFilterId = f.id;
        activeFreq = f.freq;
        updateFrequencyDisplay();
        
        if (oscillatorNode && audioCtx) {
          oscillatorNode.frequency.setValueAtTime(activeFreq, audioCtx.currentTime);
        }
        
        updateFiltersTable();
        drawChart();
      }
    });
    
    filtersTableBody.appendChild(tr);
  });
  
  // Wire up event listeners inside the table dynamically
  document.querySelectorAll('.table-input').forEach(input => {
    input.addEventListener('change', (e) => {
      const id = parseInt(e.target.getAttribute('data-id'));
      const type = e.target.getAttribute('data-type');
      const val = parseFloat(e.target.value);
      
      const filter = filters.find(item => item.id === id);
      if (!filter) return;
      
      if (type === 'freq') {
        filter.freq = Math.max(20, Math.min(20000, val));
        // If updating the active filter's frequency, update sweep cursor too
        if (filter.id === activeFilterId) {
          activeFreq = filter.freq;
          updateFrequencyDisplay();
          if (oscillatorNode && audioCtx) {
            oscillatorNode.frequency.setValueAtTime(activeFreq, audioCtx.currentTime);
          }
        }
      } else if (type === 'gain') {
        filter.gain = Math.max(-20, Math.min(20, val));
      } else if (type === 'q') {
        filter.q = Math.max(0.1, Math.min(40, val));
      }
      
      if (filter.audioNode) {
        filter.audioNode.frequency.setValueAtTime(filter.freq, audioCtx ? audioCtx.currentTime : 0);
        filter.audioNode.gain.setValueAtTime(filter.gain, audioCtx ? audioCtx.currentTime : 0);
        filter.audioNode.Q.setValueAtTime(filter.q, audioCtx ? audioCtx.currentTime : 0);
      }
      
      drawChart();
      updateApoExport();
    });
  });
  
  document.querySelectorAll('.filter-bypass-check').forEach(check => {
    check.addEventListener('change', (e) => {
      const id = parseInt(e.target.getAttribute('data-id'));
      const filter = filters.find(item => item.id === id);
      if (filter) {
        filter.bypassed = e.target.checked;
        rebuildAudioGraph();
        drawChart();
        updateApoExport();
      }
    });
  });
  
  document.querySelectorAll('.delete-filter-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const id = parseInt(btn.getAttribute('data-id'));
      deleteFilter(id);
    });
  });
  
  lucide.createIcons();
}

// ----------------------------------------------------
// 5. Profile Export Logic (Equalizer APO / JSON)
// ----------------------------------------------------

function updateApoExport() {
  if (filters.length === 0) {
    apoConfigOutput.value = '';
    return;
  }
  
  // Calculate recommended preamp to prevent clipping (digital clipping headroom)
  const { totalGains } = getPEQResponse();
  let maxGain = 0;
  totalGains.forEach(g => {
    if (g > maxGain) maxGain = g;
  });
  
  let preampVal = 0;
  if (maxGain > 0) {
    preampVal = -Math.ceil(maxGain * 10) / 10;
  }
  
  let apoStr = `Preamp: ${preampVal.toFixed(1)} dB\n`;
  filters.forEach((f, idx) => {
    const status = f.bypassed ? 'OFF' : 'ON';
    apoStr += `Filter ${idx + 1}: ${status} PK Fc ${Math.round(f.freq)} Hz Gain ${f.gain.toFixed(1)} dB Q ${f.q.toFixed(2)}\n`;
  });
  
  apoConfigOutput.value = apoStr;
}

function copyApoToClipboard() {
  if (!apoConfigOutput.value) return;
  
  apoConfigOutput.select();
  document.execCommand('copy');
  
  // Visual Feedback
  const originalText = copyApoBtn.innerHTML;
  copyApoBtn.innerHTML = '<i data-lucide="check" class="btn-icon"></i> Copied!';
  lucide.createIcons();
  
  setTimeout(() => {
    copyApoBtn.innerHTML = originalText;
    lucide.createIcons();
  }, 2000);
}

function exportJson() {
  if (filters.length === 0) return;
  
  const cleanFilters = filters.map(f => ({
    freq: f.freq,
    gain: f.gain,
    q: f.q,
    bypassed: f.bypassed
  }));
  
  const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(cleanFilters, null, 2));
  const downloadAnchor = document.createElement('a');
  downloadAnchor.setAttribute("href", dataStr);
  downloadAnchor.setAttribute("download", "iem_peq_profile.json");
  document.body.appendChild(downloadAnchor);
  downloadAnchor.click();
  downloadAnchor.remove();
}

// ----------------------------------------------------
// 6. Keyboard Interactions & Smooth Sweeper Loop
// ----------------------------------------------------

let lastSweepTime = 0;

function updateSweep(time) {
  if (lastSweepTime === 0) lastSweepTime = time;
  const dt = time - lastSweepTime;
  lastSweepTime = time;
  
  let freqChanged = false;
  
  // Map sweep speed slider (1 to 5) to exact factor per frame (at 60 FPS):
  // Speed 1 (Very Slow): 0.00008 (~0.5% change per second, extremely precise for high-Q peaks)
  // Speed 2 (Slow):      0.00020 (~1.2% change per second)
  // Speed 3 (Medium):    0.00050 (~3.0% change per second)
  // Speed 4 (Fast):      0.00150 (~9.4% change per second)
  // Speed 5 (Very Fast):  0.00400 (~27.0% change per second)
  const speedFactors = [0.00008, 0.00020, 0.00050, 0.00150, 0.00400];
  const factor = speedFactors[sweepSpeed - 1] || 0.00050;
  
  if (keysPressed['ArrowRight']) {
    activeFreq = Math.min(20000, activeFreq * (1 + factor));
    freqChanged = true;
  }
  if (keysPressed['ArrowLeft']) {
    activeFreq = Math.max(20, activeFreq / (1 + factor));
    freqChanged = true;
  }
  
  if (freqChanged) {
    updateFrequencyDisplay();
    
    // Update live oscillator
    if (oscillatorNode && audioCtx) {
      oscillatorNode.frequency.setValueAtTime(activeFreq, audioCtx.currentTime);
    }
    
    // Highlight nearest filter automatically when scanning
    updateActiveFilterSelection();
    
    updateFiltersTable();
    drawChart();
  }
  
  requestAnimationFrame(updateSweep);
}

// Handle global key events
window.addEventListener('keydown', (e) => {
  // Prevent browser scrolling and default actions for program keys
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' ', 'w', 's', 'W', 'S'].includes(e.key)) {
    e.preventDefault();
  }
  
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
    keysPressed[e.key] = true;
  }
  
  if (e.key === 'ArrowUp') {
    adjustGain(0.5);
  }
  if (e.key === 'ArrowDown') {
    adjustGain(-0.5);
  }
  if (e.key.toLowerCase() === 'w') {
    adjustQ(1.1); // Make filter narrower
  }
  if (e.key.toLowerCase() === 's') {
    adjustQ(1 / 1.1); // Make filter wider
  }
  if (e.key === ' ') {
    togglePlay();
  }
});

window.addEventListener('keyup', (e) => {
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
    keysPressed[e.key] = false;
  }
});

// ----------------------------------------------------
// 7. Click & Drag on Chart to Sweep / Select
// ----------------------------------------------------

let isDraggingChart = false;

function handleChartInteraction(e) {
  const rect = canvas.getBoundingClientRect();
  const x = e.clientX - rect.left;
  
  // Only register sweeps if within visual plot area bounds
  const xMin = padLeft;
  const xMax = rect.width - padRight;
  
  if (x >= xMin && x <= xMax) {
    const width = rect.width;
    activeFreq = getFreqFromX(x, width);
    // Boundary check
    activeFreq = Math.max(20, Math.min(20000, activeFreq));
    
    updateFrequencyDisplay();
    
    if (oscillatorNode && audioCtx) {
      oscillatorNode.frequency.setValueAtTime(activeFreq, audioCtx.currentTime);
    }
    
    updateActiveFilterSelection();
    updateFiltersTable();
    drawChart();
  }
}

canvas.addEventListener('mousedown', (e) => {
  isDraggingChart = true;
  handleChartInteraction(e);
});

window.addEventListener('mousemove', (e) => {
  if (isDraggingChart) {
    handleChartInteraction(e);
  }
});

window.addEventListener('mouseup', () => {
  isDraggingChart = false;
});

// Touch support for mobile/tablets
canvas.addEventListener('touchstart', (e) => {
  isDraggingChart = true;
  if (e.touches.length > 0) {
    handleChartInteraction(e.touches[0]);
  }
});

canvas.addEventListener('touchmove', (e) => {
  if (isDraggingChart && e.touches.length > 0) {
    handleChartInteraction(e.touches[0]);
  }
});

canvas.addEventListener('touchend', () => {
  isDraggingChart = false;
});

// ----------------------------------------------------
// 8. Event Listeners for UI Panels
// ----------------------------------------------------

togglePlayBtn.addEventListener('click', togglePlay);

bypassEqBtn.addEventListener('click', () => {
  eqBypassed = !eqBypassed;
  if (eqBypassed) {
    bypassEqBtn.classList.add('active');
    bypassEqBtn.querySelector('.btn-text').innerText = 'EQ Bypassed';
  } else {
    bypassEqBtn.classList.remove('active');
    bypassEqBtn.querySelector('.btn-text').innerText = 'Bypass EQ';
  }
  
  rebuildAudioGraph();
  drawChart();
  updateApoExport();
});

volumeSlider.addEventListener('input', () => {
  volumeVal.innerText = `${volumeSlider.value}%`;
  if (isPlaying && masterGain && audioCtx) {
    masterGain.gain.setTargetAtTime(getSafeVolume(), audioCtx.currentTime, 0.01);
  }
});

speedSlider.addEventListener('input', () => {
  sweepSpeed = parseInt(speedSlider.value);
  const labels = ['Very Slow', 'Slow', 'Medium', 'Fast', 'Very Fast'];
  speedVal.innerText = labels[sweepSpeed - 1];
});

clearFiltersBtn.addEventListener('click', () => {
  filters = [];
  activeFilterId = null;
  rebuildAudioGraph();
  updateFiltersTable();
  drawChart();
  updateApoExport();
});

copyApoBtn.addEventListener('click', copyApoToClipboard);
exportJsonBtn.addEventListener('click', exportJson);

// ----------------------------------------------------
// 9. Initial Load & Setup
// ----------------------------------------------------

function resizeCanvas() {
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.parentNode.getBoundingClientRect();
  canvas.width = rect.width * dpr;
  canvas.height = rect.height * dpr;
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  drawChart();
}

// Set up UI components & resize listener
window.addEventListener('resize', resizeCanvas);

// Kick off
document.addEventListener('DOMContentLoaded', () => {
  lucide.createIcons();
  updateFrequencyDisplay();
  resizeCanvas();
  requestAnimationFrame(updateSweep);
});
