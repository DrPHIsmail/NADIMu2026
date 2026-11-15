// Supabase client and the RPC wrapper used by every screen.
const cfg = window.NADIMU_CONFIG;

export const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'nadimu-auth' }
});

export class ApiError extends Error {
  constructor(code, message, network = false) {
    super(message);
    this.code = code;
    this.network = network;
  }
}

const NETWORK_RE = /failed to fetch|networkerror|network request failed|load failed|fetcherror|timeout|aborted/i;

function toApiError(error) {
  if (!error) return new ApiError('ERROR', 'Ralat tidak diketahui.');
  const msg = String(error.message || '');
  if ((!error.code || error.code === '') && NETWORK_RE.test(msg + ' ' + (error.details || ''))) {
    return new ApiError('NETWORK', 'Tiada sambungan ke pelayan.', true);
  }
  if (error.code === 'P0001') return new ApiError(msg, error.hint || msg);
  if (error.code === '42501') return new ApiError('NOT_AUTHORIZED', 'Akses ditolak untuk tindakan ini.');
  if (error.code === 'PGRST301' || error.code === 'PGRST303' || /jwt/i.test(msg)) {
    return new ApiError('SESSION_EXPIRED', 'Sesi log masuk telah tamat. Sila log masuk semula.');
  }
  return new ApiError(error.code || 'ERROR', msg || 'Ralat tidak diketahui.');
}

export async function rpc(fn, args = {}) {
  if (!navigator.onLine) throw new ApiError('NETWORK', 'Peranti luar talian.', true);
  let result;
  try {
    result = await sb.rpc(fn, args);
  } catch (e) {
    throw new ApiError('NETWORK', 'Tiada sambungan ke pelayan.', true);
  }
  if (result.error) throw toApiError(result.error);
  return result.data;
}
