/** Map bounds from west, south, east and north in degrees, as MapLibre's `getBounds()` gives them. */
export function viewBounds(west: number, south: number, east: number, north: number) {
  return {
    getWest: () => west, getSouth: () => south, getEast: () => east, getNorth: () => north,
    contains: ([lon, lat]: [number, number]) => lon >= west && lon <= east && lat >= south && lat <= north
  };
}

/** Preview map with the controls and projection used by the route editor and planner fixtures. */
export function mockMap(container: HTMLElement) {
  const noop = () => {};
  const toggle = () => ({ isEnabled: () => false, enable: noop, disable: noop, disableRotation: noop, enableRotation: noop });
  return {
    getContainer: () => container,
    getCanvasContainer: () => container,
    getCanvas: () => ({ style: { cursor: '' } }),
    dragPan: toggle(),
    dragRotate: toggle(),
    touchZoomRotate: toggle(),
    touchPitch: toggle(),
    keyboard: toggle(),
    on: noop, off: noop, once: noop,
    getBearing: () => 0, getPitch: () => 0, getZoom: () => 9,
    easeTo: noop, fitBounds: noop,
    getBounds: () => viewBounds(-180, -90, 180, 90),
    getLayersOrder: () => [] as string[],
    getSource: () => undefined,
    getLayer: () => undefined,
    addSource: noop, removeSource: noop, addLayer: noop, removeLayer: noop,
    hasImage: () => true, addImage: noop, removeImage: noop,
    project: ([lon, lat]: [number, number]) => ({ x: lon * 10, y: lat * 10 }),
    unproject: ([x, y]: [number, number]) => ({ lat: y / 10, lng: x / 10, wrap: () => ({ lat: y / 10, lng: x / 10 }) })
  };
}
