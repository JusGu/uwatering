let mobileExists = false,
  desktopExists = false;

function checkIfGraphNeeded() {
  if (window.innerWidth < 640 && !mobileExists) {
    mobileExists = true;
    makeGraph("chart-container-mobile");
  } else if (window.innerWidth >= 640 && !desktopExists) {
    desktopExists = true;
    makeGraph("chart-container");
  }
}

function makeGraph(containerId) {
  const container = document.getElementById(containerId);
  const width = container.clientWidth;
  const height = container.clientHeight;

  const nodeRadius = 8;
  const defaultNodeColor = "#B8B8B8";
  const highlighedNodeColor = "#294B63";
  const defaultEdgeColor = "#E5E5E5";

  const svg = d3
    .select(`#${containerId}`)
    .append("svg")
    .attr("width", "100%")
    .attr("height", "100%")
    .attr("viewBox", `0 0 ${width} ${height}`)
    .style("background-color", "#FAF8F8")
    .style("cursor", "move");

  const g = svg.append("g");

  const zoom = d3
    .zoom()
    // the fitted view of the full ring can need a scale below 0.1 on small
    // (mobile) containers, so allow zooming out far enough to reach it
    .scaleExtent([0.05, 4])
    .on("zoom", (event) => {
      g.attr("transform", event.transform);
    });

  svg.call(zoom);

  webringData.sites.forEach((site, index) => {
    site.id = `node-${index}`;
  });

  const simulation = d3
    .forceSimulation()
    .force(
      "link",
      d3
        .forceLink()
        .id((d) => d.id)
        .distance(100)
    )
    .force("charge", d3.forceManyBody().strength(-100))
    .force("center", d3.forceCenter(width / 2, height / 2))
    .force("collision", d3.forceCollide().radius(nodeRadius * 2))
    .alphaDecay(0.02)
    .velocityDecay(0.4);

  const links = webringData.sites.map((site, index) => ({
    source: site.id,
    target: webringData.sites[(index + 1) % webringData.sites.length].id,
  }));

  const link = g
    .append("g")
    .selectAll("line")
    .data(links)
    .enter()
    .append("line")
    .attr("stroke", defaultEdgeColor)
    .attr("stroke-opacity", 1)
    .attr("stroke-width", 1);

  const node = g
    .append("g")
    .selectAll("g")
    .data(webringData.sites)
    .enter()
    .append("g")
    .call(
      d3
        .drag()
        .on("start", dragstarted)
        .on("drag", dragged)
        .on("end", dragended)
    );

  node
    .append("circle")
    .attr("r", nodeRadius)
    .attr("fill", defaultNodeColor)
    .on("mouseover", handleMouseOver)
    .on("mouseout", handleMouseOut)
    .on("click", handleClick);

  // Add labels for nodes
  node
    .append("text")
    .attr("class", "font-latinMonoCondOblique")
    .attr("dx", 12)
    .attr("dy", 4)
    .text(d => d.website.replace(/^https?:\/\//, ""))
    .attr("fill", "#4F587C")
    .style("font-size", "12px");

  simulation.nodes(webringData.sites).on("tick", ticked);

  simulation.force("link").links(links);

  function fitToView() {
    const width = container.clientWidth;
    const height = container.clientHeight;

    // the container can be hidden (mobile footer panel collapsed); fitting to
    // a zero size would corrupt the transform, so report failure and let the
    // caller retry once the container is visible again
    if (!width || !height) return false;

    let minX = Infinity,
      minY = Infinity;
    let maxX = -Infinity,
      maxY = -Infinity;

    node.each((d) => {
      minX = Math.min(minX, d.x);
      minY = Math.min(minY, d.y);
      maxX = Math.max(maxX, d.x);
      maxY = Math.max(maxY, d.y);
    });

    const padding = 50;
    minX -= padding;
    minY -= padding;
    maxX += padding;
    maxY += padding;

    // fit the padded extent exactly; an extra shrink factor on top of the
    // padding made the ring needlessly tiny in the small mobile container
    const scale = Math.min(width / (maxX - minX), height / (maxY - minY));

    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;

    svg
      .transition()
      .duration(750)
      .call(
        zoom.transform,
        d3.zoomIdentity
          .translate(width / 2, height / 2)
          .scale(scale)
          .translate(-centerX, -centerY)
      );
    return true;
  }

  function ticked() {
    link
      .attr("x1", (d) => d.source.x)
      .attr("y1", (d) => d.source.y)
      .attr("x2", (d) => d.target.x)
      .attr("y2", (d) => d.target.y);
    node.attr("transform", (d) => `translate(${d.x},${d.y})`);
  }

  function dragstarted(event, d) {
    if (!event.active) simulation.alphaTarget(0.3).restart();
    svg.style("cursor", "grabbing");
    d.fx = d.x;
    d.fy = d.y;
  }

  function dragged(event, d) {
    d.fx = event.x;
    d.fy = event.y;
  }

  function dragended(event, d) {
    if (!event.active) simulation.alphaTarget(0);
    svg.style("cursor", "grab");
    d.fx = null;
    d.fy = null;
  }

  function handleMouseOver(event, d) {
    d3.select(this).attr("fill", highlighedNodeColor);
    svg.style("cursor", "pointer");
  }

  function handleMouseOut(event, d) {
    d3.select(this).attr("fill", getNodeColor(d));
    svg.style("cursor", "move");
  }

  function handleClick(event, d) {
    window.open(d.website, "_blank");
  }

  function getNodeColor(d) {
    // highlight from whichever search box has text: on mobile only
    // #search-mobile is reachable, and it was previously never read here
    const desktopInput = document.getElementById("search");
    const mobileInput = document.getElementById("search-mobile");
    const searchTerm = (
      (mobileInput && mobileInput.value) ||
      (desktopInput && desktopInput.value) ||
      ""
    ).toLowerCase();

    if (searchTerm === "") {
      return defaultNodeColor;
    } else {
      return d.name.toLowerCase().includes(searchTerm) ||
        d.year.toString().includes(searchTerm) ||
        d.website.toLowerCase().includes(searchTerm)
        ? highlighedNodeColor
        : defaultNodeColor;
    }
  }

  ["search", "search-mobile"].forEach((inputId) => {
    const input = document.getElementById(inputId);
    if (input) {
      input.addEventListener("input", (e) => {
        highlightAndZoomToNodes(e.target.value);
      });
    }
  });

  function highlightAndZoomToNodes(searchTerm) {
    searchTerm = searchTerm.toLowerCase();

    node.selectAll("circle").attr("fill", (d) => {
      if (searchTerm === "") {
        return defaultNodeColor;
      }
      const matches =
        d.name.toLowerCase().includes(searchTerm) ||
        d.year.toString().includes(searchTerm) ||
        d.website.toLowerCase().includes(searchTerm);
      return matches ? highlighedNodeColor : defaultNodeColor;
    });

    const totalNodes = webringData.sites.length;
    const highlightedNodes = searchTerm
      ? node
          .filter(
            (d) =>
              d.name.toLowerCase().includes(searchTerm) ||
              d.year.toString().includes(searchTerm) ||
              d.website.toLowerCase().includes(searchTerm)
          )
          .size()
      : 0;

    const statsText = searchTerm
      ? `Sites: ${totalNodes} | Highlighted: ${highlightedNodes}`
      : `Sites: ${totalNodes}`;

    const statsDisplay = svg.select("#stats-display");
    statsDisplay.text(statsText);

    const textWidth = statsDisplay.node().getComputedTextLength();
    const statsBackground = svg.select("#stats-background");
    statsBackground.attr("width", textWidth + 20).attr("height", 25);

    if (searchTerm) {
      const matchingNodes = node.filter(
        (d) =>
          d.name.toLowerCase().includes(searchTerm) ||
          d.year.toString().includes(searchTerm) ||
          d.website.toLowerCase().includes(searchTerm)
      );

      if (matchingNodes.size() > 0) {
        let minX = Infinity,
          minY = Infinity;
        let maxX = -Infinity,
          maxY = -Infinity;

        matchingNodes.each((d) => {
          minX = Math.min(minX, d.x);
          minY = Math.min(minY, d.y);
          maxX = Math.max(maxX, d.x);
          maxY = Math.max(maxY, d.y);
        });

        const padding = 100;
        minX -= padding;
        minY -= padding;
        maxX += padding;
        maxY += padding;

        // read the live container size; the width/height captured when the
        // graph was built go stale after rotation or a breakpoint change
        const currentWidth = container.clientWidth;
        const currentHeight = container.clientHeight;

        const scale =
          Math.min(currentWidth / (maxX - minX), currentHeight / (maxY - minY)) * 0.9;

        const centerX = (minX + maxX) / 2;
        const centerY = (minY + maxY) / 2;

        svg
          .transition()
          .duration(750)
          .call(
            zoom.transform,
            d3.zoomIdentity
              .translate(currentWidth / 2, currentHeight / 2)
              .scale(scale)
              .translate(-centerX, -centerY)
          );
      }
    } else {
      fitToView();
    }
  }

  window.addEventListener("hashchange", () => {
    const hash = window.location.hash.slice(1);
    if (hash) {
      setTimeout(() => {
        highlightAndZoomToNodes(decodeURIComponent(hash));
      }, 2000);
    }
  });

  if (window.location.hash) {
    const hash = window.location.hash.slice(1);
    setTimeout(() => {
      highlightAndZoomToNodes(decodeURIComponent(hash));
    }, 2000);
  }

  simulation.on("tick", () => {
    ticked();
    if (simulation.alpha() < 0.1) {
      simulation.alphaTarget(0);
      // only stop watching once a fit actually happened; if the container
      // was hidden, keep the listener so a later tick can fit for real
      if (fitToView()) {
        simulation.on("tick", ticked);
      }
    }
  });

  window.addEventListener("resize", () => {
    const newWidth = container.clientWidth;
    const newHeight = container.clientHeight;

    // hidden container (mobile footer panel collapsed): a zero size viewBox
    // would corrupt the graph, and there is nothing to refit yet
    if (!newWidth || !newHeight) return;

    svg.attr("viewBox", `0 0 ${newWidth} ${newHeight}`);

    statsDisplay.attr("y", newHeight - 10);
    statsBackground.attr("y", newHeight - 30);

    simulation.force("center", d3.forceCenter(newWidth / 2, newHeight / 2));

    // do not restart the simulation on resize: mobile browsers fire resize
    // while scrolling (url bar show/hide), which made the graph re-animate
    // and jump on every scroll. Refit the existing layout instead.
    fitToView();
  });

  const statsDisplay = svg
    .append("text")
    .attr("class", "font-latinMonoCondOblique italic")
    .attr("id", "stats-display")
    .attr("x", 10)
    .attr("y", height - 13)
    .attr("fill", "white")
    .attr("font-size", "1rem");

  const statsBackground = svg
    .append("rect")
    .attr("id", "stats-background")
    .attr("fill", "#4F587C")
    .attr("opacity", 0.5)
    .attr("x", 5)
    .attr("y", height - 30)
    .attr("rx", 5)
    .attr("ry", 5);

  statsBackground.raise();
  statsDisplay.raise();

  const totalNodes = webringData.sites.length;
  statsDisplay.text(`Sites: ${totalNodes}`);

  const textWidth = statsDisplay.node().getComputedTextLength();
  statsBackground.attr("width", textWidth + 20).attr("height", 25);
}

document.addEventListener("DOMContentLoaded", checkIfGraphNeeded);
window.addEventListener("resize", checkIfGraphNeeded);
