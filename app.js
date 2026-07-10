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
let sourceGainNode = null;

// Sweep Assist Panel State
let activeTab = 'tab-multitone';
let isMultiToneEnabled = false;
let multiToneCount = 5;
let multiToneSpacing = 2; // 1=1/12, 2=1/6, 3=1/4, 4=1/3 Octave
let multiToneSoloIndex = -1; // -1 for none, or 0 to multiToneCount-1

// Audio Nodes for Assist Modes
let multiToneOscillators = [];
let multiToneGains = [];

// Resonance Mapper Wizard State
let mapperActive = false;
let mapperMinFreq = 4000;
let mapperMaxFreq = 10000;
let mapperNumPoints = 8;
let mapperFrequencies = [];
let mapperAdjacentGradients = []; // length N-1
let mapperDistance2Gradients = []; // length N-2
let mapperCurrentStep = 0; // 0 to 2*N - 4 (total 2N-3 steps)
let mapperActiveTone = 'A'; // 'A' or 'B'
let mapperLoudness = [];
let mapperAlternateInterval = null;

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



function getMultiToneFrequencies() {
  const center = activeFreq;
  const spacingFactors = [1/12, 1/6, 1/4, 1/3];
  const s = spacingFactors[multiToneSpacing - 1] || 1/6;
  
  if (multiToneCount === 3) {
    return [
      center * Math.pow(2, -s),
      center,
      center * Math.pow(2, s)
    ];
  } else {
    return [
      center * Math.pow(2, -2*s),
      center * Math.pow(2, -s),
      center,
      center * Math.pow(2, s),
      center * Math.pow(2, 2*s)
    ];
  }
}

function cleanupActiveSources() {
  if (oscillatorNode) {
    try { oscillatorNode.stop(); } catch (e) {}
    oscillatorNode.disconnect();
    oscillatorNode = null;
  }

  multiToneOscillators.forEach(osc => {
    try { osc.stop(); } catch (e) {}
    osc.disconnect();
  });
  multiToneOscillators = [];
  multiToneGains.forEach(g => {
    g.disconnect();
  });
  multiToneGains = [];
}

function initAudio() {
  if (audioCtx) return;
  
  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  
  // Create master routing nodes
  sourceGainNode = audioCtx.createGain();
  sourceGainNode.gain.value = 1.0;
  
  masterGain = audioCtx.createGain();
  masterGain.gain.value = 0; // Start muted
  
  // Rebuild the audio routing graph
  rebuildAudioGraph();
  
  // Connect master gain to physical destination output
  masterGain.connect(audioCtx.destination);
  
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
  if (!audioCtx) return;
  
  // 1. Terminate and cleanup existing source nodes to prevent leakages/clashes
  cleanupActiveSources();
  
  // 2. Clear old filters connections
  if (sourceGainNode) {
    sourceGainNode.disconnect();
  }
  filters.forEach(f => {
    if (f.audioNode) {
      try { f.audioNode.disconnect(); } catch (e) {}
      f.audioNode = null;
    }
  });
  
  // 3. Setup and connect current source mode to sourceGainNode
  if (isMultiToneEnabled) {
    const freqs = getMultiToneFrequencies();
    for (let i = 0; i < multiToneCount; i++) {
      const osc = audioCtx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freqs[i];
      
      const gainNode = audioCtx.createGain();
      const baseGain = 1.0 / Math.sqrt(multiToneCount);
      const isSoloActive = (multiToneSoloIndex !== -1);
      gainNode.gain.value = isSoloActive ? (multiToneSoloIndex === i ? 1.0 : 0.0) : baseGain;
      
      osc.connect(gainNode);
      gainNode.connect(sourceGainNode);
      osc.start();
      
      multiToneOscillators.push(osc);
      multiToneGains.push(gainNode);
    }
  } else {
    oscillatorNode = audioCtx.createOscillator();
    oscillatorNode.type = 'sine';
    oscillatorNode.frequency.value = activeFreq;
    oscillatorNode.connect(sourceGainNode);
    oscillatorNode.start();
  }
  
  // 4. Rebuild serial PEQ filter chain routing from sourceGainNode to masterGain
  let prevNode = sourceGainNode;
  
  filters.forEach(f => {
    if (f.bypassed || eqBypassed) return;
    
    const node = audioCtx.createBiquadFilter();
    node.type = 'peaking';
    node.frequency.value = f.freq;
    node.Q.value = f.q;
    node.gain.value = f.gain;
    
    f.audioNode = node;
    prevNode.connect(node);
    prevNode = node;
  });
  
  prevNode.connect(masterGain);
}

function syncActiveFrequency() {
  if (!audioCtx) return;
  const now = audioCtx.currentTime;
  
  if (isMultiToneEnabled) {
    const freqs = getMultiToneFrequencies();
    for (let i = 0; i < multiToneCount; i++) {
      if (multiToneOscillators[i]) {
        multiToneOscillators[i].frequency.setValueAtTime(freqs[i], now);
      }
    }
  } else {
    if (oscillatorNode) {
      oscillatorNode.frequency.setValueAtTime(activeFreq, now);
    }
  }
  
  if (isPlaying && masterGain) {
    const targetVol = getSafeVolume();
    masterGain.gain.setTargetAtTime(targetVol, now, 0.01);
  }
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
    masterGain.gain.setTargetAtTime(0, audioCtx.currentTime, 0.015);
    isPlaying = false;
    togglePlayBtn.innerHTML = '<i data-lucide="play" class="btn-icon"></i><span class="btn-text">Start Tone</span>';
  } else {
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
  renderSoloButtons();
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
        
        syncActiveFrequency();
        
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
          syncActiveFrequency();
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
// 5a. Sweep Assist UI & Wizard Controllers
// ----------------------------------------------------

function renderSoloButtons() {
  const container = document.getElementById('soloButtonsContainer');
  if (!container) return;
  
  container.innerHTML = '';
  
  if (!isMultiToneEnabled) {
    container.innerHTML = '<span class="text-muted" style="font-size: 0.78rem;">Enable Multi-Tone Mode first.</span>';
    return;
  }
  
  const freqs = getMultiToneFrequencies();
  
  // "All" button
  const allRow = document.createElement('div');
  allRow.className = 'solo-row';
  
  const allBtn = document.createElement('button');
  allBtn.className = `solo-btn ${multiToneSoloIndex === -1 ? 'active' : ''}`;
  allBtn.innerText = 'ALL';
  allBtn.addEventListener('click', () => {
    multiToneSoloIndex = -1;
    rebuildAudioGraph();
    renderSoloButtons();
  });
  allRow.appendChild(allBtn);
  
  // Add placeholder spacer to align with other rows
  const spacer = document.createElement('div');
  spacer.className = 'solo-btn-spacer';
  allRow.appendChild(spacer);
  
  container.appendChild(allRow);
  
  // Individual tone buttons
  for (let i = 0; i < multiToneCount; i++) {
    const row = document.createElement('div');
    row.className = 'solo-row';
    
    const btn = document.createElement('button');
    btn.className = `solo-btn ${multiToneSoloIndex === i ? 'active' : ''}`;
    btn.innerText = `T${i+1}: ${Math.round(freqs[i])}Hz`;
    btn.addEventListener('click', () => {
      if (multiToneSoloIndex === i) {
        multiToneSoloIndex = -1;
      } else {
        multiToneSoloIndex = i;
      }
      rebuildAudioGraph();
      renderSoloButtons();
      drawChart();
    });
    row.appendChild(btn);
    
    // "+" button to add filter at this frequency
    const addBtn = document.createElement('button');
    addBtn.className = 'btn btn-secondary btn-icon-only';
    addBtn.innerHTML = '<i data-lucide="plus"></i>';
    addBtn.title = `Add filter at ${Math.round(freqs[i])}Hz`;
    addBtn.addEventListener('click', () => {
      const freq = Math.round(freqs[i]);
      const filter = createFilter(freq, 0, 3.0);
      activeFilterId = filter.id;
      
      updateFiltersTable();
      drawChart();
      updateApoExport();
    });
    row.appendChild(addBtn);
    
    container.appendChild(row);
  }
  
  // Re-run lucide to render the '+' icons in dynamically created buttons
  lucide.createIcons();
}

function startAlternateTimer() {
  stopAlternateTimer();
  mapperAlternateInterval = setInterval(() => {
    if (!mapperActive) {
      stopAlternateTimer();
      return;
    }
    const nextTone = (mapperActiveTone === 'A') ? 'B' : 'A';
    selectMapperTone(nextTone);
  }, 800);
}

function stopAlternateTimer() {
  if (mapperAlternateInterval) {
    clearInterval(mapperAlternateInterval);
    mapperAlternateInterval = null;
  }
}

function startMapper() {
  const minInput = document.getElementById('mapperMinFreq');
  const maxInput = document.getElementById('mapperMaxFreq');
  const numPointsInput = document.getElementById('mapperNumPoints');
  
  if (!minInput || !maxInput || !numPointsInput) return;
  
  const minF = parseFloat(minInput.value);
  const maxF = parseFloat(maxInput.value);
  const numP = parseInt(numPointsInput.value);
  
  if (isNaN(minF) || isNaN(maxF) || minF >= maxF || minF < 20 || maxF > 20000) {
    alert("Please enter a valid frequency range between 20 Hz and 20,000 Hz (Min must be less than Max).");
    return;
  }
  
  if (isNaN(numP) || numP < 4 || numP > 15) {
    alert("Please enter a valid number of test points between 4 and 15.");
    return;
  }
  
  mapperMinFreq = minF;
  mapperMaxFreq = maxF;
  mapperNumPoints = numP;
  mapperCurrentStep = 0;
  mapperActive = true;
  mapperAdjacentGradients = [];
  mapperDistance2Gradients = [];
  mapperLoudness = [];
  
  // Generate N logarithmically spaced frequencies
  mapperFrequencies = [];
  for (let i = 0; i < mapperNumPoints; i++) {
    const freq = minF * Math.pow(maxF / minF, i / (mapperNumPoints - 1));
    mapperFrequencies.push(Math.round(freq * 10) / 10);
  }
  
  // Hide start view, show active step view
  document.getElementById('mapperStartView').style.display = 'none';
  document.getElementById('mapperActiveView').style.display = 'block';
  document.getElementById('mapperResultView').style.display = 'none';
  
  // Make sure normal multi-tone mode is off during wizard sweeps
  isMultiToneEnabled = false;
  const mtToggle = document.getElementById('multiToneToggle');
  if (mtToggle) mtToggle.checked = false;
  
  // Automatically start audio if it's paused, for smooth UX
  if (!isPlaying) {
    togglePlay();
  }
  
  // Set up alternating timer if checked
  const autoAlt = document.getElementById('mapperAutoAlternate');
  if (autoAlt && autoAlt.checked) {
    startAlternateTimer();
  } else {
    stopAlternateTimer();
  }
  
  updateMapperStep();
}

function updateMapperStep() {
  const j = mapperCurrentStep;
  const N = mapperNumPoints;
  let idxA, idxB;
  let isAdjacent = true;
  
  if (j < N - 1) {
    idxA = j;
    idxB = j + 1;
    isAdjacent = true;
  } else {
    const k = j - (N - 1);
    idxA = k;
    idxB = k + 2;
    isAdjacent = false;
  }
  
  const toneAFreq = mapperFrequencies[idxA];
  const toneBFreq = mapperFrequencies[idxB];
  const totalSteps = (N - 1) + (N - 2);
  
  document.getElementById('mapperToneAFreqVal').innerText = Math.round(toneAFreq);
  document.getElementById('mapperToneBFreqVal').innerText = Math.round(toneBFreq);
  
  const stepTypeLabel = isAdjacent ? "(Adjacent Pair)" : "(Step-2 Bridge)";
  document.getElementById('mapperStepInfo').innerText = `Step ${j + 1} of ${totalSteps} ${stepTypeLabel}`;
  
  const progressPct = (j / totalSteps) * 100;
  document.getElementById('mapperProgressFill').style.width = `${progressPct}%`;
  
  // Default to Tone A on step start
  mapperActiveTone = 'A';
  activeFreq = toneAFreq;
  updateFrequencyDisplay();
  syncActiveFrequency();
  drawChart();
  
  updateMapperToneButtons();
}

function updateMapperToneButtons() {
  const playA = document.getElementById('playMapperToneABtn');
  const playB = document.getElementById('playMapperToneBBtn');
  
  if (playA && playB) {
    if (mapperActiveTone === 'A') {
      playA.classList.add('active');
      playB.classList.remove('active');
    } else {
      playA.classList.remove('active');
      playB.classList.add('active');
    }
  }
}

function selectMapperTone(tone) {
  mapperActiveTone = tone;
  const j = mapperCurrentStep;
  const N = mapperNumPoints;
  let idxA, idxB;
  if (j < N - 1) {
    idxA = j;
    idxB = j + 1;
  } else {
    const k = j - (N - 1);
    idxA = k;
    idxB = k + 2;
  }
  activeFreq = (tone === 'A') ? mapperFrequencies[idxA] : mapperFrequencies[idxB];
  
  updateFrequencyDisplay();
  syncActiveFrequency();
  drawChart();
  updateMapperToneButtons();
}

function chooseMapperGradient(value) {
  const j = mapperCurrentStep;
  const N = mapperNumPoints;
  const totalSteps = (N - 1) + (N - 2);
  
  if (j < N - 1) {
    mapperAdjacentGradients[j] = value;
  } else {
    mapperDistance2Gradients[j - (N - 1)] = value;
  }
  
  if (j >= totalSteps - 1) {
    finishMapper();
  } else {
    mapperCurrentStep++;
    updateMapperStep();
  }
}

function cancelMapper() {
  mapperActive = false;
  stopAlternateTimer();
  
  document.getElementById('mapperStartView').style.display = 'block';
  document.getElementById('mapperActiveView').style.display = 'none';
  document.getElementById('mapperResultView').style.display = 'none';
  
  rebuildAudioGraph();
  drawChart();
}

function finishMapper() {
  mapperActive = false;
  stopAlternateTimer();
  
  const N = mapperNumPoints;
  
  // Gauss-Seidel Solver for overdetermined relative loudness mapping
  let L = new Array(N).fill(0);
  // Initial estimate by integrating adjacent gradients
  for (let i = 0; i < N - 1; i++) {
    L[i+1] = L[i] + mapperAdjacentGradients[i];
  }
  
  // Create connection lists: L_k - L_j = diff
  const connections = Array.from({ length: N }, () => []);
  for (let i = 0; i < N - 1; i++) {
    const diff = mapperAdjacentGradients[i];
    connections[i].push({ neighbor: i+1, diff: -diff });
    connections[i+1].push({ neighbor: i, diff: diff });
  }
  for (let i = 0; i < N - 2; i++) {
    const diff = mapperDistance2Gradients[i];
    connections[i].push({ neighbor: i+2, diff: -diff });
    connections[i+2].push({ neighbor: i, diff: diff });
  }
  
  // Gauss-Seidel relaxation optimization
  for (let iter = 0; iter < 300; iter++) {
    for (let k = 1; k < N; k++) {
      let sum = 0;
      const list = connections[k];
      for (let c of list) {
        sum += L[c.neighbor] + c.diff;
      }
      L[k] = sum / list.length;
    }
  }
  
  mapperLoudness = L;
  
  // Shift values so that minimum is exactly 0 (makes bars start at baseline)
  const minL = Math.min(...mapperLoudness);
  mapperLoudness = mapperLoudness.map(val => val - minL);
  
  const maxL = Math.max(...mapperLoudness);
  
  document.getElementById('mapperActiveView').style.display = 'none';
  document.getElementById('mapperResultView').style.display = 'block';
  
  // Identify local peaks and valleys
  const peaks = [];
  const valleys = [];
  
  for (let i = 0; i < mapperNumPoints; i++) {
    const val = mapperLoudness[i];
    const prev = (i > 0) ? mapperLoudness[i-1] : -Infinity;
    const next = (i < mapperNumPoints - 1) ? mapperLoudness[i+1] : -Infinity;
    
    const prevMin = (i > 0) ? mapperLoudness[i-1] : Infinity;
    const nextMin = (i < mapperNumPoints - 1) ? mapperLoudness[i+1] : Infinity;
    
    let isPeak = false;
    let isValley = false;
    
    if (mapperNumPoints > 1) {
      if (i === 0) {
        if (val > next) isPeak = true;
        if (val < nextMin) isValley = true;
      } else if (i === mapperNumPoints - 1) {
        if (val > prev) isPeak = true;
        if (val < prevMin) isValley = true;
      } else {
        if (val > prev && val > next) isPeak = true;
        if (val < prev && val < next) isValley = true;
      }
    }
    
    if (isPeak) peaks.push(i);
    if (isValley) valleys.push(i);
  }
  
  renderMapperChart(peaks, valleys, maxL);
}

function renderMapperChart(peaks, valleys, maxL) {
  const chartContainer = document.getElementById('mapperResultChart');
  if (!chartContainer) return;
  
  chartContainer.innerHTML = '';
  
  for (let i = 0; i < mapperNumPoints; i++) {
    const freq = mapperFrequencies[i];
    const val = mapperLoudness[i];
    
    // Scale down bars slightly to make room for labels and buttons inside 210px container
    const heightPct = (maxL > 0) ? (val / maxL) * 60 + 10 : 50;
    
    const wrapper = document.createElement('div');
    wrapper.className = 'mapper-chart-bar-wrapper';
    
    let badgeText = '';
    const isPeak = peaks.includes(i);
    const isValley = valleys.includes(i);
    const isPeakOrValley = isPeak || isValley;
    
    if (isPeak) {
      wrapper.classList.add('peak');
      badgeText = 'Peak';
    } else if (isValley) {
      wrapper.classList.add('valley');
      badgeText = 'Valley';
    }
    
    wrapper.innerHTML = `
      ${badgeText ? `<span class="mapper-chart-badge">${badgeText}</span>` : ''}
      <div class="mapper-chart-bar" style="height: ${heightPct}%;"></div>
      <span class="mapper-chart-label">${Math.round(freq)}</span>
      <button class="mapper-bar-filter-btn" 
              style="visibility: ${isPeakOrValley ? 'visible' : 'hidden'}; pointer-events: ${isPeakOrValley ? 'auto' : 'none'};"
              title="Add filter at ${Math.round(freq)} Hz">
        +
      </button>
    `;
    
    wrapper.addEventListener('click', () => {
      document.querySelectorAll('.mapper-chart-bar-wrapper').forEach(w => w.classList.remove('active'));
      wrapper.classList.add('active');
      
      activeFreq = freq;
      updateFrequencyDisplay();
      
      isMultiToneEnabled = false;
      const mtToggle = document.getElementById('multiToneToggle');
      if (mtToggle) mtToggle.checked = false;
      
      rebuildAudioGraph();
      syncActiveFrequency();
      drawChart();
    });
    
    // Wire up filter button click
    if (isPeakOrValley) {
      const filterBtn = wrapper.querySelector('.mapper-bar-filter-btn');
      if (filterBtn) {
        filterBtn.addEventListener('click', (e) => {
          e.stopPropagation(); // Stop click from selecting/activating the bar wrapper
          createMapperFilter(freq, isPeak);
          filterBtn.disabled = true;
          filterBtn.innerText = '✓';
          filterBtn.classList.add('created');
        });
      }
    }
    
    chartContainer.appendChild(wrapper);
  }
}

function createMapperFilter(freq, isPeak) {
  // Create with 0dB gain and standard Q=3
  const filter = createFilter(freq, 0, 3.0);
  activeFilterId = filter.id;
  
  updateFiltersTable();
  drawChart();
  updateApoExport();
}

// ----------------------------------------------------
// 6. Keyboard Interactions & Smooth Sweeper Loop
// ----------------------------------------------------

let lastSweepTime = 0;

function updateSweep(time) {
  if (mapperActive) {
    lastSweepTime = time;
    requestAnimationFrame(updateSweep);
    return;
  }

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
  let factor = speedFactors[sweepSpeed - 1] || 0.00050;
  if (keysPressed['Shift']) {
    factor *= 4;
  }
  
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
    
    syncActiveFrequency();
    
    // Highlight nearest filter automatically when scanning
    updateActiveFilterSelection();
    
    updateFiltersTable();
    drawChart();
  }
  
  requestAnimationFrame(updateSweep);
}

// Handle global key events
window.addEventListener('keydown', (e) => {
  if (mapperActive && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'w', 's', 'W', 'S'].includes(e.key)) {
    e.preventDefault();
    return;
  }

  // Prevent browser scrolling and default actions for program keys
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' ', 'w', 's', 'W', 'S'].includes(e.key)) {
    e.preventDefault();
  }
  
  keysPressed['Shift'] = e.shiftKey;
  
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
  if (e.key === 'Shift') {
    keysPressed['Shift'] = false;
  } else {
    keysPressed['Shift'] = e.shiftKey;
  }
});

// ----------------------------------------------------
// 7. Click & Drag on Chart to Sweep / Select
// ----------------------------------------------------

let isDraggingChart = false;

function handleChartInteraction(e) {
  if (mapperActive) return;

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
    
    syncActiveFrequency();
    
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
  renderSoloButtons();
  resizeCanvas();
  
  // Tab switching setup
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
      
      btn.classList.add('active');
      const tabId = btn.getAttribute('data-tab');
      document.getElementById(tabId).classList.add('active');
      activeTab = tabId;
      
      if (tabId !== 'tab-mapper' && mapperActive) {
        cancelMapper();
      }
    });
  });
  
  // Multi Tone controls
  const multiToneToggle = document.getElementById('multiToneToggle');
  const multiToneCountSelect = document.getElementById('multiToneCount');
  const multiToneSpacingSlider = document.getElementById('multiToneSpacingSlider');
  const multiToneSpacingVal = document.getElementById('multiToneSpacingVal');
  
  if (multiToneToggle) {
    multiToneToggle.addEventListener('change', (e) => {
      isMultiToneEnabled = e.target.checked;
      multiToneSoloIndex = -1;
      rebuildAudioGraph();
      renderSoloButtons();
      drawChart();
    });
  }
  
  if (multiToneCountSelect) {
    multiToneCountSelect.addEventListener('change', (e) => {
      multiToneCount = parseInt(e.target.value);
      multiToneSoloIndex = -1;
      rebuildAudioGraph();
      renderSoloButtons();
      drawChart();
    });
  }
  
  if (multiToneSpacingSlider) {
    multiToneSpacingSlider.addEventListener('input', (e) => {
      multiToneSpacing = parseInt(e.target.value);
      const labels = ['1/12 Octave', '1/6 Octave', '1/4 Octave', '1/3 Octave'];
      if (multiToneSpacingVal) multiToneSpacingVal.innerText = labels[multiToneSpacing - 1];
      
      rebuildAudioGraph();
      renderSoloButtons();
      drawChart();
    });
  }
  
  // Resonance Mapper Setup
  const startMapperBtn = document.getElementById('startMapperBtn');
  const mapperChooseMuchABtn = document.getElementById('mapperChooseMuchABtn');
  const mapperChooseABtn = document.getElementById('mapperChooseABtn');
  const mapperChooseEqualBtn = document.getElementById('mapperChooseEqualBtn');
  const mapperChooseBBtn = document.getElementById('mapperChooseBBtn');
  const mapperChooseMuchBBtn = document.getElementById('mapperChooseMuchBBtn');
  const playMapperToneABtn = document.getElementById('playMapperToneABtn');
  const playMapperToneBBtn = document.getElementById('playMapperToneBBtn');
  const cancelMapperBtn = document.getElementById('cancelMapperBtn');
  const restartMapperBtn = document.getElementById('restartMapperBtn');
  const mapperAutoAlternate = document.getElementById('mapperAutoAlternate');
  
  if (startMapperBtn) startMapperBtn.addEventListener('click', startMapper);
  if (mapperChooseMuchABtn) mapperChooseMuchABtn.addEventListener('click', () => chooseMapperGradient(-2));
  if (mapperChooseABtn) mapperChooseABtn.addEventListener('click', () => chooseMapperGradient(-1));
  if (mapperChooseEqualBtn) mapperChooseEqualBtn.addEventListener('click', () => chooseMapperGradient(0));
  if (mapperChooseBBtn) mapperChooseBBtn.addEventListener('click', () => chooseMapperGradient(1));
  if (mapperChooseMuchBBtn) mapperChooseMuchBBtn.addEventListener('click', () => chooseMapperGradient(2));
  
  if (playMapperToneABtn) playMapperToneABtn.addEventListener('click', () => {
    if (mapperAutoAlternate) mapperAutoAlternate.checked = false;
    stopAlternateTimer();
    selectMapperTone('A');
  });
  if (playMapperToneBBtn) playMapperToneBBtn.addEventListener('click', () => {
    if (mapperAutoAlternate) mapperAutoAlternate.checked = false;
    stopAlternateTimer();
    selectMapperTone('B');
  });
  
  if (cancelMapperBtn) cancelMapperBtn.addEventListener('click', cancelMapper);
  if (restartMapperBtn) restartMapperBtn.addEventListener('click', () => {
    document.getElementById('mapperStartView').style.display = 'block';
    document.getElementById('mapperResultView').style.display = 'none';
  });
  
  if (mapperAutoAlternate) {
    mapperAutoAlternate.addEventListener('change', (e) => {
      if (e.target.checked) {
        startAlternateTimer();
      } else {
        stopAlternateTimer();
      }
    });
  }
  
  requestAnimationFrame(updateSweep);
});
