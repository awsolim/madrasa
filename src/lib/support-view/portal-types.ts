// The viewer uses the production portal components. This is its scoped read
// transport, not a second set of screen models or a target-user auth session.
export type PortalRow = Record<string, unknown>;
export type PortalBundle = {
  profile: PortalRow;
  tables: Record<string, PortalRow[]>;
  publicDetails: Record<string, PortalRow>;
};
