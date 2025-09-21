import React, { useMemo, useRef, useState } from 'react'
import Plot from 'react-plotly.js'
import html2canvas from 'html2canvas'
import jsPDF from 'jspdf'

const API_BASE = (() => {
  const envBase = import.meta?.env?.VITE_API_BASE
  if (envBase) return envBase
  try {
    const u = new URL(window.location.href)
    // If served by Flask (port 5000), use same-origin API with relative paths
    if (u.port === '5000') return ''
    // Otherwise, assume dev split servers
    u.protocol = 'http:'
    u.hostname = '127.0.0.1'
    u.port = '5000'
    return u.origin
  } catch {
    return 'http://127.0.0.1:5000'
  }
})()

const apiUrl = (path) => (API_BASE ? `${API_BASE}${path}` : path)

// Build a binary tree layout (or a forest) from step.nodes using parentId links
function toBinaryTree(step) {
  if (!step || !Array.isArray(step.nodes)) return null
  const nodes = step.nodes
  const byId = new Map(nodes.map(n => [n.id, n]))
  const children = new Map()
  const hasParent = new Set()
  for (const n of nodes) {
    if (n.parentId) {
      hasParent.add(n.id)
      if (!children.has(n.parentId)) children.set(n.parentId, [])
      children.get(n.parentId).push(n.id)
    }
  }
  // Roots: nodes without a parentId or whose parent is not present yet (intermediate steps)
  const roots = []
  for (const n of nodes) {
    if (!n.parentId || !byId.has(n.parentId)) roots.push(n.id)
  }
  // If empty, bail out
  if (roots.length === 0) return null

  // Tidy layout: compute x positions by leaf order, y by depth
  const pos = new Map() // id -> {x, y}
  const widths = new Map() // subtree leaf counts

  function computeWidth(id) {
    const kids = children.get(id) || []
    if (kids.length === 0) {
      widths.set(id, 1)
      return 1
    }
    let w = 0
    for (const c of kids) w += computeWidth(c)
    widths.set(id, w)
    return w
  }
  function assign(id, xStart, xEnd, depth) {
    const kids = children.get(id) || []
    if (kids.length === 0) {
      const x = (xStart + xEnd) / 2
      pos.set(id, { x, y: -depth })
      return
    }
    // divide range by child widths
    let cur = xStart
    const centers = []
    for (const c of kids) {
      const w = widths.get(c) || 1
      const seg = (xEnd - xStart) * (w / (widths.get(id) || w))
      const cStart = cur
      const cEnd = cur + seg
      assign(c, cStart, cEnd, depth + 1)
      const cp = pos.get(c)
      centers.push(cp.x)
      cur = cEnd
    }
    const x = centers.reduce((a,b)=>a+b,0) / centers.length
    pos.set(id, { x, y: -depth })
  }

  // Layout each root in a separate band
  let forestStart = 0
  const gap = 2 // gap between trees
  for (const r of roots) computeWidth(r)
  for (const r of roots) {
    const w = widths.get(r) || 1
    const start = forestStart
    const end = start + Math.max(2, w)
    assign(r, start, end, 0)
    forestStart = end + gap
  }

  // Build Plotly traces for edges and nodes
  const edgeX = []
  const edgeY = []
  for (const [p, kids] of children.entries()) {
    const pp = pos.get(p)
    for (const c of kids) {
      const cp = pos.get(c)
      if (!pp || !cp) continue
      edgeX.push(pp.x, cp.x, null)
      edgeY.push(pp.y, cp.y, null)
    }
  }

  const nodeX = []
  const nodeY = []
  const texts = []
  const ids = []
  const colors = []

  const leftId = step?.merge?.left?.id
  const rightId = step?.merge?.right?.id
  const parentId = step?.merge?.parent?.id

  for (const n of nodes) {
    const p = pos.get(n.id)
    if (!p) continue
    nodeX.push(p.x)
    nodeY.push(p.y)
    texts.push(`${n.label}`)
    ids.push(n.id)
    if (n.id === leftId || n.id === rightId) colors.push('#a6e3a1')
    else if (n.id === parentId) colors.push('#f2cdcd')
    else colors.push('#89b4fa')
  }

  return {
    edges: {
      x: edgeX,
      y: edgeY,
    },
    nodes: {
      x: nodeX,
      y: nodeY,
      text: texts,
      ids,
      colors,
    },
  }
}

export default function App() {
  const [fileSizes, setFileSizes] = useState('5, 10, 20, 30')
  const [mode, setMode] = useState('greedy') // 'greedy' | 'sequential'
  const [compare, setCompare] = useState(false)

  const [steps, setSteps] = useState([])
  const [stepsAlt, setStepsAlt] = useState([]) // for comparison (sequential)
  const [currentStep, setCurrentStep] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [autoPlay, setAutoPlay] = useState(false)
  const [speed, setSpeed] = useState('very_slow') // very_slow | slow | normal | fast

  const [showDefinition, setShowDefinition] = useState(false)
  const [showAlgorithm, setShowAlgorithm] = useState(false)
  const [activeTopic, setActiveTopic] = useState('Optimal Merge Pattern')
  const reportRef = useRef(null)

  React.useEffect(() => {
    let timer
    const delays = { very_slow: 3000, slow: 1500, normal: 800, fast: 300 }
    const intervalMs = delays[speed] ?? 1200
    if (autoPlay && steps.length > 0) {
      timer = setInterval(() => {
        setCurrentStep((prev) => {
          if (prev >= steps.length - 1) return 0
          return prev + 1
        })
      }, intervalMs)
    }

    return () => timer && clearInterval(timer)
  }, [autoPlay, steps, speed])

  // Download CSV of steps (primary and optional alternate)
  const handleDownloadCSV = () => {
    const toRows = (arr, label) => {
      if (!arr || arr.length === 0) return []
      return arr.map((s, i) => [label, i + 1, s.action, s.merged_size ?? '', s.total_cost ?? '', (s.cumulative_costs?.[i]) ?? ''])
    }
    const header = ['branch','step','action','merged_size','total_cost','cumulative_cost_at_step']
    const rows = [header]
    rows.push(...toRows(steps, compare ? 'greedy' : mode))
    if (compare) rows.push(...toRows(stepsAlt, 'sequential'))

    const csv = rows.map(r => r.map(v => {
      const s = String(v ?? '')
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g,'""') + '"' : s
    }).join(','))
    .join('\n')

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = compare ? 'merge_report_compare.csv' : 'merge_report.csv'
    a.click()
    URL.revokeObjectURL(url)
  }

  // Download PDF by capturing the visualization area
  const handleDownloadPDF = async () => {
    const node = reportRef.current
    if (!node) return
    const canvas = await html2canvas(node, { backgroundColor: '#0b1220', scale: 2 })
    const imgData = canvas.toDataURL('image/png')
    const pdf = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' })
    const pageWidth = pdf.internal.pageSize.getWidth()
    const pageHeight = pdf.internal.pageSize.getHeight()
    const imgWidth = pageWidth - 40
    const imgHeight = canvas.height * (imgWidth / canvas.width)
    const y = (pageHeight - imgHeight) / 2
    pdf.text('Optimal Merge Pattern Report', 40, 32)
    pdf.addImage(imgData, 'PNG', 20, Math.max(40, y), imgWidth, Math.min(imgHeight, pageHeight - 60))
    pdf.save(compare ? 'merge_report_compare.pdf' : 'merge_report.pdf')
  }

  const handleVisualize = async () => {
    setLoading(true)
    setError('')
    setSteps([])
    setStepsAlt([])
    setCurrentStep(0)
    try {
      const payload = fileSizes
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
        .map((s) => parseInt(s, 10))
      if (payload.some((n) => Number.isNaN(n))) {
        setError('Input must be a comma-separated list of integers')
        setLoading(false)
        return
      }
      const res = await fetch(apiUrl('/api/visualize'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ files: payload, mode, compare }),
      })
      const data = await res.json()
      console.log('Visualization response', data)
      if (!res.ok) throw new Error(data.error || 'Request failed')
      if (compare && data.mode === 'compare') {
        setSteps(data.greedy?.steps || [])
        setStepsAlt(data.sequential?.steps || [])
      } else {
        setSteps(data.steps || [])
        setStepsAlt([])
      }
      setCurrentStep(0)
    } catch (e) {
      setError(e.message)
    } finally {
      setLoading(false)
    }
  }

  const currentPrimaryStep = steps[currentStep]
  const currentAltStep = stepsAlt[currentStep]

  const treeData = useMemo(() => toBinaryTree(currentPrimaryStep), [currentPrimaryStep])
  const treeDataAlt = useMemo(() => toBinaryTree(currentAltStep), [currentAltStep])
  const heapBar = useMemo(() => {
    const step = currentPrimaryStep
    if (!step) return null
    const left = step.merge?.left?.size
    const right = step.merge?.right?.size
    const colors = step.current_heap.map((v) => (v === left || v === right ? '#a6e3a1' : '#7aa2f7'))
    return {
      x: step.current_heap,
      y: step.current_heap.map((_, i) => `h${i}`),
      type: 'bar',
      orientation: 'h',
      marker: { color: colors },
    }
  }, [currentPrimaryStep])

  // Cumulative cost line chart (primary + optional alt for compare)
  const costChartData = useMemo(() => {
    const traces = []
    if (steps.length > 0) {
      const last = steps[steps.length - 1]
      const cum = last.cumulative_costs || []
      traces.push({
        x: cum.map((_, i) => i + 1),
        y: cum,
        type: 'scatter',
        mode: 'lines+markers',
        name: 'Primary',
        line: { color: '#7aa2f7', width: 3 },
        marker: { color: '#7aa2f7' },
      })
    }
    if (stepsAlt.length > 0) {
      const last = stepsAlt[stepsAlt.length - 1]
      const cum = last.cumulative_costs || []
      traces.push({
        x: cum.map((_, i) => i + 1),
        y: cum,
        type: 'scatter',
        mode: 'lines+markers',
        name: 'Alternate',
        line: { color: '#a6e3a1', width: 3 },
        marker: { color: '#a6e3a1' },
      })
    }
    return traces
  }, [steps, stepsAlt])

  // Download report (JSON)
  const handleDownload = () => {
    const payload = compare
      ? { compare: true, primaryMode: 'greedy', greedy: steps, sequential: stepsAlt }
      : { mode, steps }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = compare ? 'merge_report_compare.json' : 'merge_report.json'
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="container">
      <header className="header">
        <h1>Optimal Merge Pattern Visualizer</h1>
        <p className="subtitle">Greedy merging using a min-heap with step-by-step visuals</p>
      </header>

      <div className="layout">
        <aside className="sidebar">
          <div className="card">
            <h3>Input Files</h3>
            <input
              value={fileSizes}
              onChange={(e) => setFileSizes(e.target.value)}
              placeholder="e.g., 5, 10, 20, 30"
            />
            <div className="row">
              <label className="radio"><input type="radio" name="mode" value="greedy" checked={mode==='greedy'} onChange={() => setMode('greedy')} /> Greedy</label>
              <label className="radio"><input type="radio" name="mode" value="sequential" checked={mode==='sequential'} onChange={() => setMode('sequential')} /> Non-Greedy</label>
            </div>
            <label className="chk">
              <input type="checkbox" checked={compare} onChange={(e) => setCompare(e.target.checked)} /> Compare Greedy vs Non-Greedy
            </label>
            <button className="primary" disabled={loading} onClick={handleVisualize}>
              {loading ? 'Running…' : 'Run Visualization'}
            </button>
            {steps.length > 0 && (
              <div className="controls">
                <button onClick={() => setCurrentStep((s) => Math.max(0, s - 1))}>Previous</button>
                <button onClick={() => setCurrentStep((s) => Math.min((compare? Math.max(steps.length, stepsAlt.length) : steps.length) - 1, s + 1))}>Next</button>
                <button onClick={() => setAutoPlay((p) => !p)}>{autoPlay ? 'Pause' : 'Play'}</button>
                <button onClick={() => setCurrentStep(0)}>Restart</button>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <span>Speed</span>
                  <select value={speed} onChange={(e) => setSpeed(e.target.value)}>
                    <option value="very_slow">Very Slow</option>
                    <option value="slow">Slow</option>
                    <option value="normal">Normal</option>
                    <option value="fast">Fast</option>
                  </select>
                </label>
                <button onClick={handleDownload}>Download JSON</button>
                <button onClick={handleDownloadCSV}>Download CSV</button>
                <button onClick={handleDownloadPDF}>Download PDF</button>
              </div>
            )}
            {error && <p className="error">{error}</p>}
          </div>
          {steps.length > 0 && (
            <div className="card info">
              <h3>Step {currentStep + 1} / {compare ? Math.max(steps.length, stepsAlt.length) : steps.length}</h3>
              {currentPrimaryStep && <>
                <p>{currentPrimaryStep.action}</p>
                <p><strong>Total Cost:</strong> {currentPrimaryStep.total_cost}</p>
              </>}
            </div>
          )}

          <div className="card">
            <h3>Learn</h3>
            <div className="controls">
              <button onClick={() => setShowDefinition(true)}>Definition</button>
              <button onClick={() => setShowAlgorithm(true)}>Algorithm</button>
            </div>
          </div>
        </aside>

        <main className="content" ref={reportRef}>
          {!compare && (
            <div className="viz">
              <div className="panel">
                <h3>Merge Tree (Binary)</h3>
                {treeData ? (
                  <Plot
                    data={[
                      {
                        type: 'scatter',
                        mode: 'lines',
                        x: treeData.edges.x,
                        y: treeData.edges.y,
                        line: { color: '#3b4966' },
                        hoverinfo: 'skip',
                      },
                      {
                        type: 'scatter',
                        mode: 'markers+text',
                        x: treeData.nodes.x,
                        y: treeData.nodes.y,
                        text: treeData.nodes.text,
                        textposition: 'top center',
                        marker: { size: 14, color: treeData.nodes.colors, line: { color: '#0b1220', width: 1 } },
                        hovertemplate: '%{text}<extra></extra>'
                      },
                    ]}
                    layout={{
                      paper_bgcolor: '#0b1220',
                      plot_bgcolor: '#0b1220',
                      font: { color: '#e5e9f0' },
                      height: 420,
                      margin: { t: 20, l: 10, r: 10, b: 10 },
                      xaxis: { visible: false },
                      yaxis: { visible: false },
                    }}
                    config={{ displayModeBar: false }}
                    style={{ width: '100%', height: '100%' }}
                  />
                ) : (
                  <div className="placeholder">Run the visualization to see the binary tree</div>
                )}
              </div>
              <div className="panel">
                <h3>{mode === 'greedy' ? 'Min-Heap' : 'List Order'} (sizes)</h3>
                {heapBar ? (
                  <Plot
                    data={[heapBar]}
                    layout={{
                      paper_bgcolor: '#0b1220',
                      plot_bgcolor: '#0b1220',
                      font: { color: '#e5e9f0' },
                      height: 420,
                      margin: { t: 20, l: 40, r: 10, b: 30 },
                      xaxis: { title: 'Size' },
                      yaxis: { showticklabels: false },
                    }}
                    config={{ displayModeBar: false }}
                    style={{ width: '100%', height: '100%' }}
                  />
                ) : (
                  <div className="placeholder">{mode === 'greedy' ? 'Heap' : 'List'} will appear here</div>
                )}
              </div>
            </div>
          )}

          {compare && (
            <div className="viz">
              <div className="panel">
                <h3>Greedy (Primary) — Tree</h3>
                {treeData ? (
                  <Plot
                    data={[
                      { type: 'scatter', mode: 'lines', x: treeData.edges.x, y: treeData.edges.y, line: { color: '#3b4966' }, hoverinfo: 'skip' },
                      { type: 'scatter', mode: 'markers+text', x: treeData.nodes.x, y: treeData.nodes.y, text: treeData.nodes.text, textposition: 'top center', marker: { size: 14, color: treeData.nodes.colors, line: { color: '#0b1220', width: 1 } }, hovertemplate: '%{text}<extra></extra>' }
                    ]}
                    layout={{ paper_bgcolor: '#0b1220', plot_bgcolor: '#0b1220', font: { color: '#e5e9f0' }, height: 420, margin: { t: 20, l: 10, r: 10, b: 10 }, xaxis: { visible: false }, yaxis: { visible: false } }}
                    config={{ displayModeBar: false }}
                    style={{ width: '100%', height: '100%' }}
                  />
                ) : <div className="placeholder">Run the visualization</div>}
              </div>
              <div className="panel">
                <h3>Non-Greedy — Tree</h3>
                {treeDataAlt ? (
                  <Plot
                    data={[
                      { type: 'scatter', mode: 'lines', x: treeDataAlt.edges.x, y: treeDataAlt.edges.y, line: { color: '#3b4966' }, hoverinfo: 'skip' },
                      { type: 'scatter', mode: 'markers+text', x: treeDataAlt.nodes.x, y: treeDataAlt.nodes.y, text: treeDataAlt.nodes.text, textposition: 'top center', marker: { size: 14, color: treeDataAlt.nodes.colors, line: { color: '#0b1220', width: 1 } }, hovertemplate: '%{text}<extra></extra>' }
                    ]}
                    layout={{ paper_bgcolor: '#0b1220', plot_bgcolor: '#0b1220', font: { color: '#e5e9f0' }, height: 420, margin: { t: 20, l: 10, r: 10, b: 10 }, xaxis: { visible: false }, yaxis: { visible: false } }}
                    config={{ displayModeBar: false }}
                    style={{ width: '100%', height: '100%' }}
                  />
                ) : <div className="placeholder">Run the visualization</div>}
              </div>
            </div>
          )}

          {(steps.length > 0 || stepsAlt.length > 0) && (
            <div className="panel" style={{ marginTop: 16 }}>
              <h3>Cumulative Cost</h3>
              <Plot
                data={costChartData}
                layout={{
                  paper_bgcolor: '#0b1220',
                  plot_bgcolor: '#0b1220',
                  font: { color: '#e5e9f0' },
                  height: 340,
                  margin: { t: 20, l: 40, r: 10, b: 40 },
                  xaxis: { title: 'Step' },
                  yaxis: { title: 'Cumulative Cost' },
                  legend: { orientation: 'h' },
                }}
                config={{ displayModeBar: false }}
                style={{ width: '100%', height: '100%' }}
              />
            </div>
          )}
        </main>
      </div>

      <footer className="footer">
        <span>Made with Flask, React, and Plotly</span>
      </footer>

      {showDefinition && (
        <Modal title="Definitions" onClose={() => setShowDefinition(false)}>
          <div className="topics">
            {['Optimal Merge Pattern','Greedy Strategy','Min-Heap (Priority Queue)','Applications'].map((t) => (
              <button key={t} className={`topic ${activeTopic===t?'active':''}`} onClick={() => setActiveTopic(t)}>{t}</button>
            ))}
          </div>
          <div className="topic-content">
            {activeTopic === 'Optimal Merge Pattern' && (
              <>
                <p>Repeatedly merge the two smallest files/lists to minimize total merge cost. Cost at each step is the sum of merged sizes.</p>
                <p>Example: sizes 5, 10, 20, 30 → merge (5,10)=15, then (15,20)=35, then (35,30)=65. Total = 15+35+65 = 115.</p>
              </>
            )}
            {activeTopic === 'Greedy Strategy' && (
              <p>Greedy picks the best local choice: always merge the two smallest first. This is optimal for minimizing total merge cost.</p>
            )}
            {activeTopic === 'Min-Heap (Priority Queue)' && (
              <p>A min-heap supports fast extraction of the two smallest elements and insertion of their sum, enabling O(n log n) overall time.</p>
            )}
            {activeTopic === 'Applications' && (
              <p>Used in external sorting, optimal merging of files, and related to Huffman coding where weighted path length is minimized.</p>
            )}
          </div>
        </Modal>
      )}

      {showAlgorithm && (
        <Modal title="Algorithm" onClose={() => setShowAlgorithm(false)}>
          <h4>Greedy (Optimal)</h4>
          <ol>
            <li>Push all sizes into a min-heap.</li>
            <li>Pop two smallest a,b; cost += a+b; push a+b back.</li>
            <li>Record step for visualization.</li>
            <li>Repeat until one item remains.</li>
          </ol>
          <h4>Non-Greedy (Sequential)</h4>
          <ol>
            <li>Take the first two in the current list.</li>
            <li>Merge them, append the sum to the end.</li>
            <li>Repeat. This is generally worse than greedy.</li>
          </ol>
        </Modal>
      )}
    </div>
  )
}

function Modal({ title, children, onClose }) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>{title}</h3>
          <button className="close" onClick={onClose}>×</button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  )
}
