export const DELISTED_MODEL_MIGRATION_MAP: Readonly<Record<string, string>> = {
  'openlux::gemini-3.8-flash': 'openlux::gemini-3.6-flash',
  // BILL-037: Migrate delisted ailink / huimengi provider targets to active TopenRouter equivalents
  'ailink::doubao-seedance-2-5': 'topenrouter::doubao-seedance-2-5-260628',
  'ailink::doubao-seedance-2-5-flash': 'topenrouter::doubao-seedance-2-5-260628',
  'huimengi::seedance-2.5': 'topenrouter::doubao-seedance-2-5-260628',
  'huimengi::wan3.0-video': 'topenrouter::wan3.0-video',
}
