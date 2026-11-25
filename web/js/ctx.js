// Shared application context. app.js fills it in; views read from it.
export const ctx = {
  state: {
    session: null,
    profile: null,
    ref: null,
    ops: [],
    opId: null,
    demo: false,
    dash: null,
    premises: [],
    visits: [],
    tasks: [],
    notices: [],
    roster: null,
    staffAccounts: null,
    lastLoadedAt: null,
    realtime: 'connecting',
    online: navigator.onLine,
    tab: 'dashboard'
  },
  // filled by app.js
  call: null,
  refresh: null,
  render: null,
  switchTab: null,
  openModal: null,
  closeModal: null
};

export const role = () => ctx.state.profile?.role || null;
export const isAdmin = () => role() === 'admin';
export const isSupervisor = () => role() === 'admin' || role() === 'penyelia';
// District of the signed-in account; null means every district (all-district admin).
export const myDistrict = () => ctx.state.profile?.district || null;
export const currentOp = () => ctx.state.dash?.operation || null;
export const opLocked = () => currentOp()?.status === 'DISAHKAN';
export const teamCount = () => currentOp()?.team_count || 6;
export const kpi = () => ctx.state.dash?.kpi || null;
