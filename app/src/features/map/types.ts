export interface MapViewProps {
  query: string;                       // filter querystring without '?'
  fetchJson: <T = unknown>(path: string) => Promise<T>; // e.g. fetchJson('/api/map/tree?' + query + '&depth=4')
  onFilter: (key: string, value: string) => void;
  onOpenFiles: (filters: Record<string, string>) => void;
  areaColor: (area: string) => string;
}

/** Node of `/api/map/tree` (Drive -> Area -> Project -> Folder). `s` is bytes. */
export interface MapTreeNode {
  name: string;
  type?: 'root' | 'source' | 'area' | 'project' | 'folder' | string;
  key?: string;
  n: number;
  s: number;
  children?: MapTreeNode[];
}

/** `/api/map/graph` payload. */
export interface MapGraphNode {
  id: string;
  type: string; // area | project | source | tag ...
  label: string;
  n: number;
  s: number;
  area?: string | null;
}
export interface MapGraphEdge {
  a: string;
  b: string;
  w: number;
}
export interface MapGraphData {
  nodes: MapGraphNode[];
  edges: MapGraphEdge[];
}

export type SizeBy = 'n' | 's';
