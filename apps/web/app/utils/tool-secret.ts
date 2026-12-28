/** An API key skills may use, as Settings lists it: never its value. */
export interface ToolSecret {
  id: string;
  name: string;
  hint: string | null;
  headerName: string | null;
  headerPrefix: string | null;
  allowedHosts: string[];
  updatedAt: string;
}
