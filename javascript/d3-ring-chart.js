export function makeRingChart(d3, container, sites, reducedMotion) {
  const nodes = sites.map((site, index) => ({ ...site, memberIndex: index }));
  const links = nodes.map((_, index) => ({ source: index, target: (index + 1) % nodes.length }));
  const nodeRadius = 9;
  const ringRadius = 14;
  const ringStrokeWidth = 2;
  const minZoomScale = 0.05;
  const defaultNodeColor = "#B8B8B8";
  const highlightedNodeColor = "#B26500";
  const hoverNodeColor = "#294B63";
  let hasActiveQuery = false;
  let matchingNodes = [];
  let visibleNodes = new Map();
  let width = 0;
  let height = 0;

  const svg = d3.select(container).append("svg")
    .attr("width", "100%")
    .attr("height", "100%")
    .attr("role", "img")
    .attr("aria-label", "Interactive webring graph; the member directory lists every destination")
    .style("background-color", "#fffefb")
    .style("cursor", "grab");

  const drift = svg.append("g").attr("class", "ring-drift");
  const hitArea = drift.append("rect")
    .attr("x", -4).attr("y", -4).attr("fill", "transparent");
  const graph = drift.append("g");
  const canHover = window.matchMedia("(hover: hover)");
  let hovering = false;
  let dragging = false;
  let zooming = false;
  let userZooming = false;
  let visible = false;
  let scrollTarget;
  let scrollFrame;
  let scrollFrameTime;

  function updateDrift() {
    drift.attr("data-idle", visible && !document.hidden && !hovering && !dragging && !zooming ? "" : null);
  }

  new IntersectionObserver(([entry]) => {
    visible = entry.intersectionRatio > 0;
    updateDrift();
  }).observe(container);
  document.addEventListener("visibilitychange", updateDrift);
  svg
    .on("pointerenter", event => {
      hovering = canHover.matches && event.pointerType !== "touch";
      updateDrift();
    })
    .on("pointerleave", () => {
      hovering = false;
      updateDrift();
    });

  const zoom = d3.zoom().scaleExtent([minZoomScale, 4])
    .on("start", event => {
      if (event.sourceEvent) {
        userZooming = true;
        stopScrollFollow();
      }
      zooming = true;
      updateDrift();
    })
    .on("zoom", event => {
      graph.attr("transform", event.transform);
      updateLabels(event.transform);
    })
    .on("end", () => {
      zooming = false;
      userZooming = false;
      updateDrift();
    });
  const lines = graph.append("g").selectAll("line").data(links).join("line")
    .attr("stroke", "#E5E5E5")
    .attr("stroke-width", 1.5)
    .attr("vector-effect", "non-scaling-stroke");
  const node = graph.append("g").selectAll("g").data(nodes).join("g");
  const rings = node.append("circle")
    .attr("r", ringRadius)
    .attr("fill", "none")
    .attr("stroke", highlightedNodeColor)
    .attr("stroke-width", ringStrokeWidth)
    .attr("pointer-events", "none")
    .attr("display", "none");
  const circles = node.append("circle")
    .attr("r", nodeRadius)
    .attr("fill", defaultNodeColor)
    .attr("stroke", "#fffefb")
    .attr("stroke-width", 1.5)
    .style("cursor", "pointer")
    .on("click", (event, member) => window.open(member.website, "_blank", "noopener"));

  circles
    .on("pointerenter", function () {
      if (canHover.matches) d3.select(this).attr("fill", hoverNodeColor);
    })
    .on("pointerleave", function () {
      d3.select(this).attr("fill", defaultNodeColor);
    });

  const labelX = 17;
  const labelY = 5;
  const labels = node.append("text")
    .attr("class", "font-latinMonoCondOblique")
    .attr("dx", labelX)
    .attr("dy", labelY)
    .attr("fill", "#4F587C")
    .attr("font-size", 16)
    .style("pointer-events", "none")
    .attr("visibility", "hidden")
    .text(member => member.name);
  const labelBounds = nodes.map(member => ({
    x: labelX, y: labelY - 16, width: member.name.length * 8.5, height: 19,
  }));
  let laidOutLabels = new Set();
  let previousLabelScale = 1;

  function overlaps(a, b) {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  }

  function updateLabels({ x, y, k } = d3.zoomTransform(drift.node())) {
    if (!width || !height) return;
    const labelScale = Math.min(k, 1);
    const localScale = labelScale / k;
    if (localScale !== previousLabelScale) {
      labels.attr("transform", localScale === 1 ? null :
        `translate(${labelX * (1 - localScale)},${labelY * (1 - localScale)}) scale(${localScale})`);
      previousLabelScale = localScale;
    }
    const viewport = { left: 0, top: 0, right: width, bottom: height };
    const dots = [];
    const candidates = [];
    for (const member of nodes) {
      const sx = x + member.x * k;
      const sy = y + member.y * k;
      const match = isSearchMatch(member);
      const radius = (match ? ringRadius + ringStrokeWidth / 2 : nodeRadius + 0.75) * k;
      const dot = { member, left: sx - radius, top: sy - radius, right: sx + radius, bottom: sy + radius };
      if (!overlaps(dot, viewport)) continue;
      dots.push(dot);
      if (k < 0.45 && !(hasActiveQuery ? match : visibleNodes.has(member))) continue;
      const bounds = labelBounds[member.memberIndex];
      const left = sx + labelX * k + (bounds.x - labelX) * labelScale;
      const top = sy + labelY * k + (bounds.y - labelY) * labelScale;
      const box = {
        left: left - 2, top: top - 2,
        right: left + bounds.width * labelScale + 2,
        bottom: top + bounds.height * labelScale + 2,
      };
      if (box.left < 0 || box.top < 0 || box.right > width || box.bottom > height) continue;
      const distance = (sx - width / 2) ** 2 + (sy - height / 2) ** 2;
      candidates.push({ member, match, box, distance });
    }

    candidates.sort((a, b) => Number(b.match) - Number(a.match) || a.distance - b.distance);
    const placed = [];
    const next = new Set();
    for (const { member, match, box } of candidates) {
      if ((!match && dots.some(dot => dot.member !== member && overlaps(dot, box))) ||
          placed.some(other => overlaps(other, box))) continue;
      placed.push(box);
      next.add(member);
    }
    labels.each(function (member) {
      const shown = next.has(member);
      if (shown !== laidOutLabels.has(member)) this.setAttribute("visibility", shown ? "visible" : "hidden");
    });
    laidOutLabels = next;
  }

  drift.call(zoom);

  const statsBackground = svg.append("rect")
    .attr("pointer-events", "none")
    .attr("fill", "#544635").attr("x", 5).attr("rx", 5).attr("height", 25);
  const stats = svg.append("text")
    .attr("pointer-events", "none")
    .attr("class", "font-latinMonoCondOblique italic")
    .attr("x", 10).attr("fill", "#fffefb").attr("font-size", "1rem");

  function sizeStatsBackground() {
    statsBackground.attr("width", stats.node().getComputedTextLength() + 10);
  }

  document.fonts.ready.then(() => {
    labels.each(function (member) {
      const bounds = this.getBBox();
      if (bounds.width && bounds.height) labelBounds[member.memberIndex] = bounds;
    });
    sizeStatsBackground();
    updateLabels();
  });

  const simulation = d3.forceSimulation(nodes)
    .force("link", d3.forceLink(links).distance(100))
    .force("charge", d3.forceManyBody().strength(-100))
    .force("center", d3.forceCenter())
    .force("collision", d3.forceCollide(nodeRadius * 2))
    .alphaDecay(0.02)
    .velocityDecay(0.4)
    .stop();

  node.call(d3.drag()
    .on("start", (event, member) => {
      stopScrollFollow();
      if (!event.active) simulation.alphaTarget(0.3).restart();
      dragging = true;
      updateDrift();
      svg.style("cursor", "grabbing");
      member.fx = member.x;
      member.fy = member.y;
    })
    .on("drag", (event, member) => {
      member.fx = event.x;
      member.fy = event.y;
    })
    .on("end", (event, member) => {
      if (!event.active) simulation.alphaTarget(0);
      dragging = Boolean(event.active);
      updateDrift();
      svg.style("cursor", "grab");
      member.fx = null;
      member.fy = null;
    }));

  function isSearchMatch(member) {
    return hasActiveQuery && matchingNodes.includes(member);
  }

  function draw() {
    lines
      .attr("x1", edge => edge.source.x).attr("y1", edge => edge.source.y)
      .attr("x2", edge => edge.target.x).attr("y2", edge => edge.target.y);
    node.attr("transform", member => `translate(${member.x},${member.y})`);
    updateLabels();
  }
  simulation.on("tick", draw);
  simulation.tick(115);
  draw();

  function getFrame(selected) {
    const [minX, maxX] = d3.extent(selected, member => member.x);
    const [minY, maxY] = d3.extent(selected, member => member.y);
    return { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, spanX: maxX - minX, spanY: maxY - minY };
  }

  function getVisibleFrame() {
    let totalWeight = 0;
    let cx = 0;
    let cy = 0;
    for (const [member, weight] of visibleNodes) {
      totalWeight += weight;
      cx += member.x * weight;
      cy += member.y * weight;
    }
    cx /= totalWeight;
    cy /= totalWeight;

    let radiusX = 0;
    let radiusY = 0;
    for (const [member, weight] of visibleNodes) {
      radiusX = Math.max(radiusX, Math.abs(member.x - cx) * weight);
      radiusY = Math.max(radiusY, Math.abs(member.y - cy) * weight);
    }
    return { cx, cy, spanX: 2 * radiusX, spanY: 2 * radiusY };
  }

  function stopScrollFollow() {
    if (scrollFrame !== undefined) cancelAnimationFrame(scrollFrame);
    scrollFrame = undefined;
    scrollFrameTime = undefined;
    scrollTarget = undefined;
  }

  function stepScrollFollow(time) {
    const target = scrollTarget;
    const { x, y, k } = d3.zoomTransform(drift.node());
    if (Math.abs(target.x - x) <= 0.5 && Math.abs(target.y - y) <= 0.5 && Math.abs(target.k - k) <= 0.002) {
      stopScrollFollow();
      drift.call(zoom.transform, target);
      return;
    }

    const frameDuration = 1000 / 60;
    const elapsed = scrollFrameTime === undefined ? frameDuration : time - scrollFrameTime;
    const progress = 1 - 0.88 ** (elapsed / frameDuration);
    scrollFrameTime = time;
    const next = d3.zoomIdentity
      .translate(x + (target.x - x) * progress, y + (target.y - y) * progress)
      .scale(k + (target.k - k) * progress);
    drift.call(zoom.transform, next);
    scrollFrame = requestAnimationFrame(stepScrollFollow);
  }

  function fit(mode = "instant") {
    if (mode === "scroll" && (dragging || userZooming)) return;
    if (mode !== "scroll" || reducedMotion.matches) stopScrollFollow();
    if (!width || !height || !nodes.length) return;
    const hasMatches = hasActiveQuery && matchingNodes.length > 0;
    const hasVisibleFocus = !hasActiveQuery && visibleNodes.size > 0;
    const { cx, cy, spanX, spanY } = hasVisibleFocus ? getVisibleFrame() : getFrame(hasMatches ? matchingNodes : nodes);
    const padding = hasMatches ? 100 : 50;
    const minScale = hasMatches ? 0.35 : hasVisibleFocus ? 0.55 : minZoomScale;
    const maxScale = hasMatches ? 2.2 : hasVisibleFocus ? 1.4 : 4;
    const scale = Math.max(minScale, Math.min(maxScale, width / (spanX + 2 * padding), height / (spanY + 2 * padding)));
    const transform = d3.zoomIdentity.translate(width / 2, height / 2).scale(scale)
      .translate(-cx, -cy);
    if (mode === "scroll" && !reducedMotion.matches) {
      scrollTarget = transform;
      if (scrollFrame === undefined) {
        drift.interrupt();
        scrollFrame = requestAnimationFrame(stepScrollFollow);
      }
      return;
    }
    drift.interrupt();
    if (mode === "animate" && !reducedMotion.matches) {
      drift.transition().duration(500).ease(d3.easeCubicOut).call(zoom.transform, transform);
    } else {
      drift.call(zoom.transform, transform);
    }
  }

  function measure() {
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (!w || !h || (w === width && h === height)) return;
    width = w;
    height = h;
    svg.attr("viewBox", `0 0 ${width} ${height}`);
    hitArea.attr("width", width + 8).attr("height", height + 8);
    stats.attr("y", height - 13);
    statsBackground.attr("y", height - 30);
    fit();
  }

  new ResizeObserver(measure).observe(container);
  measure();

  return {
    focusVisible(items) {
      if (hasActiveQuery) return;
      visibleNodes = new Map(items.map(({ index, weight }) => [nodes[index], weight]));
      if (d3.zoomTransform(drift.node()).k < 0.45) updateLabels();
      fit("scroll");
    },
    highlight(matches, hasQuery) {
      hasActiveQuery = hasQuery;
      matchingNodes = nodes.filter(member => matches[member.memberIndex]);
      rings.attr("display", member => isSearchMatch(member) ? null : "none");
      updateLabels();
      const count = matchingNodes.length;
      const total = `${nodes.length} ${nodes.length === 1 ? "site" : "sites"}`;
      if (count > 0) {
        stats.text(`${count}/${total} highlighted`);
      } else {
        stats.text(hasQuery ? `${total} | Highlighted: 0` : total);
      }
      sizeStatsBackground();
      fit("animate");
    },
  };
}
