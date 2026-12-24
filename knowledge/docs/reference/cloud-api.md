# Official app cloud API, authentication, and Terminal host paths (2.5.0)

This document summarizes the HTTP API surface found in the official app `com.even.sg` 2.5.0 Dart AOT strings/asm. The machine-readable path list is `$RESEARCH_DIR/knowledge/specs/app/cloud-endpoints.json` (external research input), the OpenAPI 3.1 document is `$RESEARCH_DIR/knowledge/specs/app/cloud-api.openapi.json` (external research input), and the method evidence extracted from asm is `$RESEARCH_DIR/knowledge/specs/app/cloud-methods.json` (external research input). This document is the baseline reference that groups that list in a human-readable way and adds authentication and feature context. The list was extracted from the original text of 2.5.0 `pp.txt`, then updated on 2026-12-16 after an additional review of the health API `get_info`/`update_info`, the official app's health architecture, and the Terminal PC API context.

> **Public scope note**: This catalog is observational documentation of endpoints referenced by the official app, intended for interoperability research. It is not an API contract and is not authorization to access Even services. Do not use it against accounts or data you do not own. The base URL, signatures, and schemas have not been recovered.

> **Scope and limitations**: The 229 paths below were mechanically extracted from quoted path literals (`String: "/..."` constants and the public path Set) in `blutter_out/pp.txt`. Features were classified by path name, and **the request/response JSON schema and HTTP method of every endpoint were not exhaustively recovered.** For the 11 health APIs and a few others such as `get_info`/`update_info`, asm and function names have been verified and are documented in chapter 3 of [gomore.md](../protocols/gomore.md). The signing secret and exact signing string combination are still unconfirmed ([open-questions.md](open-questions.md)). The example app functions without an Even account, login, token, or server and does not call these APIs, substituting `MockBackend`/`GoMoreLocal` as local test doubles.

> **OpenAPI method recovery scope**: For 199 of the 229 paths (200 operations, with `/v2/evenhub/menu_order` observed as both GET and POST), the HTTP method and query/body location were verified from `GlassesEvenApiClient`/`ExternalClient`/`ApiRequestPreparer`/`ApiService*` calls in blutter asm, and asm evidence for `SignedAuthTransport`/`DioMixin::request` (token refresh/exchange) and `_postConverseBackgroundForm` (Conversate background form) was manually added. The remaining 30 paths have only path literals verified and are marked with `x-method-status: unknown` and `x-unknown-method-paths` in the OpenAPI path entries; methods are not guessed. Request/response JSON schemas and the `common` header signing algorithm/key remain unconfirmed.

## 1. Authentication and common headers

The official app's network layer is verified in `even_core/network/protocol/signature_util.dart`, `even/common/api/client/glasses_even_api_authenticator.dart`, and `even/common/security/session/*`.

- **Protected header list** (headers the user cannot override in the app): `common`, `token`, `sign`, `request-id`, `region`, `content-type`, `accept` (`NetworkConfigValidator.validateProtectedHeaders` strings).
- **Request authentication string/headers**: `authv=2`, `nonce=`, `request-id`, `common`, `user-agent`, `token`, `region`, `sign`. Verified in `GlassesEvenApiAuthenticator::_authenticateCaptured` and `SignatureUtil::calculateSignature`; there is an `invalid request nonce` error string.
- **Candidate values in the `common` header** (`_encodeCommonHeader` asm strings): `openUdid`, `ringSn`, `ringVer`, `channel` (for example `googlePlay`), `sttLanguage`, `sysLanguage`, `appLanguage`, `ts`, `tzName`, `dateFmt` (`yyyy/MM/dd`, `MM/dd/yyyy`, `dd/MM/yyyy`), `timeFmt`, `unit` (`metrics`/`imperial`). App version/device info (`app_version`, `device_id`) strings are also observed in a separate logger/header path.
- **Token**: `refreshToken` is sent to `/v2/g/token/refresh`, and there is a `/v2/g/token/exchange` path. Response/storage fields: `accessToken`, `expiresIn`, `refreshExpiresIn`, `accessExpiresAtMs`, `refreshExpiresAtMs`; session storage keys include `schemaVersion`, `recordId`, `legacyToken`, `realm`, etc.
- **Path set called without a token** (public path Set in pp, 20 paths): `/v2/g/login`, `/v2/g/register`, `/g/login`, `/g/register`, `/v2/g/check_reg`, `/v2/g/send_code`, `/v2/g/pre_check_code`, `/v2/g/reset_passwd`, `/v2/g/get_privacy_urls`, `/v2/g/i18n_keys`, `/g/conf`, `/g/device`, `/g/push_token`, `/g/check_reg`, `/g/send_code`, `/g/reset_passwd`, `/g/check_update`, `/g/sn_info`, `/api/pub_version`, `/api/pub_acc_del`. (Of the 20 public paths above, 13 are included in the catalog under the `even_public_api` category, and the other 7 already in the catalog overlap other categories.)
- **Debug mock forbidden paths**: `debug.mock.slow_precheck` targets `/v2/g/is_sn_in_blacklist`, `/v2/g/check_bind`, `/v2/g/bind_device`; `debug.mock.health` targets `/v2/g/health/batch_query_window`, `/v2/g/health/query_window`, `/v2/g/health/get_latest_data`, `/v2/g/health/export`. The `X-Even-Mock` header and `SlowMock delay` string are present.

## 2. Endpoint category summary

| Category | Count | Meaning |
|---|---:|---|
| Even app API (`/v2/g/*` excluding health/jarvis/asr/evenhub) | 92 | Account, device, inbox, notes, translation, teleprompt, news, stocks, weather, settings, hotwords, file logs, etc. |
| Jarvis/Conversate (`/v2/g/jarvis/*`) | 50 | AI chat, Conversate sessions/background/sync, knowledge base, messages/sessions/topics, translation/notes |
| EvenHub cloud (`/v2/evenhub/*`, `/v2/g/evenhub/*`) | 34 | Mini-app store, install/uninstall, beta, reviews/replies, developers, ranking, search, menu order, feedback |
| Terminal/agent API (`/api/*`) | 17 | PC host (`ToPcService`) and Hark/Muse direct client paths |
| Health cloud (`/v2/g/health/*`) | 11 | See chapter 3 of [gomore.md](../protocols/gomore.md) |
| v1 services (`/v1/*`) | 7 | Separate service paths for files/transcription/noise/GrokBot, etc. |
| Even ASR cloud (`/v2/g/even_asr/*`) | 3 | Audio config, report, URL |
| Public API (`even_public_api`) | 13 | 10 `/g/*` paths called without a token + `/v2/g/get_privacy_urls` + `/api/pub_version`, `/api/pub_acc_del` |
| Navigation service (`/g/navigate_*`) | 2 | Autocomplete and nearby search |

## 3. Even app API (`/v2/g/*`, 92)

This classification is based on path names. The endpoints are listed in full, grouped by feature.

- **Account/authentication/token**: `/v2/g/login`, `/v2/g/register`, `/v2/g/check_reg`, `/v2/g/check_password`, `/v2/g/send_code`, `/v2/g/pre_check_code`, `/v2/g/reset_passwd`, `/v2/g/account_logout`, `/v2/g/account_del`, `/v2/g/token/refresh`, `/v2/g/token/exchange`, `/v2/g/push_token`, `/v2/g/check_app`, `/v2/g/user_info`, `/v2/g/update_set`, `/v2/g/upload_avatar`
- **Device/firmware/sync**: `/v2/g/bind_device`, `/v2/g/unbind_device`, `/v2/g/check_bind`, `/v2/g/list_devices`, `/v2/g/set_device_remark`, `/v2/g/is_sn_in_blacklist`, `/v2/g/check_firmware`, `/v2/g/check_latest_firmware`, `/v2/g/internal/check_firmware`, `/v2/g/update_glasses_settings`, `/v2/g/update_ios_app_list`, `/v2/g/unbind_terminal`, `/v2/g/get_nv?sn=`, `/v2/g/upload_nv`, `/v2/g/set_on_boarded`
- **Settings/privacy/flags**: `/v2/g/client_config`, `/v2/g/user_settings`, `/v2/g/set_profile`, `/v2/g/get_user_prefs`, `/v2/g/set_user_prefs`, `/v2/g/get_user_flags`, `/v2/g/set_user_flags`, `/v2/g/get_privacy_settings`, `/v2/g/set_privacy_settings`, `/v2/g/i18n_keys`, `/v2/g/questionnaire/available`, `/v2/g/questionnaire/submit`, `/v2/g/quota/ai/summary`, `/v2/g/quota/ai/resets/use`
- **Notes**: `/v2/g/note/create`, `/v2/g/note/delete`, `/v2/g/note/delete_all`, `/v2/g/note/get`, `/v2/g/note/get_batch`, `/v2/g/note/list`, `/v2/g/note/pin`, `/v2/g/note/update`
- **Teleprompt**: `/v2/g/teleprompt_create`, `/v2/g/teleprompt_delete`, `/v2/g/teleprompt_delete_all`, `/v2/g/teleprompt_list`, `/v2/g/teleprompt_update`
- **Translation**: `/v2/g/translate_create`, `/v2/g/translate_delete`, `/v2/g/translate_delete_all`, `/v2/g/translate_deleted_list`, `/v2/g/translate_get`, `/v2/g/translate_list`, `/v2/g/translate_sync_count`, `/v2/g/translate_update`, `/v2/g/translate_ai_summary`
- **News/stocks/weather**: `/v2/g/news_categories`, `/v2/g/news_favorites_settings`, `/v2/g/news_favorites_settings_save`, `/v2/g/news_list`, `/v2/g/news_sources`, `/v2/g/stock_favorite_create`, `/v2/g/stock_favorite_del`, `/v2/g/stock_favorite_list`, `/v2/g/stock_favorite_update`, `/v2/g/stock_intraday`, `/v2/g/stock_tickers`, `/v2/g/weather`
- **Inbox/hotwords/file logs**: `/v2/g/inbox/delete`, `/v2/g/inbox/detail`, `/v2/g/inbox/list`, `/v2/g/inbox/mark_as_read`, `/v2/g/inbox/unread_count`, `/v2/g/hotword/create`, `/v2/g/hotword/delete`, `/v2/g/hotword/get`, `/v2/g/hotword/get_batch`, `/v2/g/hotword/list`, `/v2/g/hotword/update`, `/v2/g/filelogs/feedback`, `/v2/g/filelogs/upload`

## 4. Jarvis / Conversate / knowledge base (`/v2/g/jarvis/*`, 50)

- **Chat/session/message**: `/v2/g/jarvis/chat`, `/v2/g/jarvis/session/list`, `/v2/g/jarvis/session/action/delete`, `/v2/g/jarvis/message/list`, `/v2/g/jarvis/message/action/delete`, `/v2/g/jarvis/message/sentiment`, `/v2/g/jarvis/topic/list`, `/v2/g/jarvis/app-search/recommend`, `/v2/g/jarvis/app_log/report`, `/v2/g/jarvis/ai/suggestions/`, `/v2/g/jarvis/translate/text`, `/v2/g/jarvis/note/title`, `/v2/g/jarvis/note/voice-cleanup`
- **Conversate**: `/v2/g/jarvis/conversate/asr-candidates`, `/v2/g/jarvis/conversate/background/create`, `/v2/g/jarvis/conversate/background/list`, `/v2/g/jarvis/conversate/background/remove`, `/v2/g/jarvis/conversate/background/status`, `/v2/g/jarvis/conversate/background/update`, `/v2/g/jarvis/conversate/detail`, `/v2/g/jarvis/conversate/finish`, `/v2/g/jarvis/conversate/finish/status`, `/v2/g/jarvis/conversate/heartbeat`, `/v2/g/jarvis/conversate/insights/feedback`, `/v2/g/jarvis/conversate/insights/regenerate`, `/v2/g/jarvis/conversate/list`, `/v2/g/jarvis/conversate/messages`, `/v2/g/jarvis/conversate/remove`, `/v2/g/jarvis/conversate/sentence-split`, `/v2/g/jarvis/conversate/sync/count`, `/v2/g/jarvis/conversate/sync/upload`, `/v2/g/jarvis/conversate/update`, `/v2/g/jarvis/conversate/ws`
- **Knowledge base**: `/v2/g/jarvis/knowledge-base/blacklist/add`, `/v2/g/jarvis/knowledge-base/blacklist/remove`, `/v2/g/jarvis/knowledge-base/conversate/auto-sync/update`, `/v2/g/jarvis/knowledge-base/file/list`, `/v2/g/jarvis/knowledge-base/file/remove`, `/v2/g/jarvis/knowledge-base/file/upload`, `/v2/g/jarvis/knowledge-base/file/url`, `/v2/g/jarvis/knowledge-base/info/update`, `/v2/g/jarvis/knowledge-base/info/view`, `/v2/g/jarvis/knowledge-base/reset`, `/v2/g/jarvis/knowledge-base/reset/status`, `/v2/g/jarvis/knowledge-base/source/list`, `/v2/g/jarvis/knowledge-base/task/status`, `/v2/g/jarvis/knowledge-base/tree/resource`, `/v2/g/jarvis/knowledge-base/tree/view`, `/v2/g/jarvis/knowledge-base/trigger-update`, `/v2/g/jarvis/knowledge-base/update-history`

## 5. EvenHub cloud (`/v2/evenhub/*` + `/v2/g/evenhub/*`, 34)

- **App store/install/beta**: `/v2/evenhub/app/detail`, `/v2/evenhub/app/download`, `/v2/evenhub/app/install`, `/v2/evenhub/app/uninstall`, `/v2/evenhub/app/bulk_uninstall`, `/v2/evenhub/app/bulk_latest_branch_versions`, `/v2/evenhub/beta_access`, `/v2/evenhub/app/remove_beta_access`, `/v2/evenhub/app/bulk_remove_beta_access`, `/v2/evenhub/app/created`, `/v2/evenhub/installed`, `/v2/evenhub/bulk_app_infos`, `/v2/evenhub/search`, `/v2/evenhub/ranking`, `/v2/evenhub/leaderboard`, `/v2/evenhub/menu_order`
- **Reviews/replies/reports/feedback**: `/v2/evenhub/app/reviews`, `/v2/evenhub/app/reviews/create`, `/v2/evenhub/app/reviews/delete`, `/v2/evenhub/app/reviews/detail`, `/v2/evenhub/app/reviews/overview`, `/v2/evenhub/app/reviews/update`, `/v2/evenhub/app/replies/create`, `/v2/evenhub/app/replies/delete`, `/v2/evenhub/app/replies/update`, `/v2/evenhub/app/review_prompt/shown`, `/v2/evenhub/reports/create`, `/v2/evenhub/feedback`
- **Developer/content/translation**: `/v2/evenhub/developer_info`, `/v2/evenhub/developers/apps`, `/v2/evenhub/developers/detail`, `/v2/evenhub/app/translate`, `/v2/g/evenhub/frontpage`, `/v2/g/evenhub/content/detail`

## 6. Health cloud (`/v2/g/health/*`, 11) and official app health architecture

All endpoints:

- `/v2/g/health/get_pkey`, `/v2/g/health/get_info`, `/v2/g/health/update_info`
- `/v2/g/health/sleep_report`, `/v2/g/health/sleep_stats`
- `/v2/g/health/query_window`, `/v2/g/health/batch_query_window`, `/v2/g/health/get_latest_data`
- `/v2/g/health/export`, `/v2/g/health/push`, `/v2/g/health/push_sync`

Parameters/response keys for each API and `1401`/`1700` failure handling are documented in chapter 3 of [gomore.md](../protocols/gomore.md). The official app's local DB, Health Connect, Apple Health, CSV export, and sleep score structure are also added in section 3.1 of the same document.

## 7. Even ASR / navigation / v1 services

- **Even ASR**: `/v2/g/even_asr/audio_config`, `/v2/g/even_asr/audio_report`, `/v2/g/even_asr/audio_url`. This appears to be the official app's Even AI/transcription/translation audio path; request schema details have not been recovered.
- **Navigation**: `/g/navigate_auto_complete`, `/g/navigate_nearby_search`. Auxiliary HERE SDK/place search paths.
- **v1 services**: `/v1/files`, `/v1/files/`, `/v1/transcriptions`, `/v1/transcriptions/`, `/v1/noise`, `/v1/grokbot`, and the baseline path `/v1/`. A separate set of versioned paths used for file upload, transcription, noise removal, and GrokBot calls (schema details not recovered).

## 8. Terminal/agent API (`/api/*`, 17)

The `/api/*` strings do not come from the Even cloud account API but from the **PC host/agent direct client of the Terminal feature**. `ToPcService` in `even/common/services/terminal/service/to_pc_service.dart` connects to a PC-side server (connection method choice: `tailscale`, `pinggy`, `bore`, `ngrok`, `other`).

- **ToPcService paths** (exactly 9 literals): `/api/info` (`getInfo`), `/api/providers` (`getProviders`), `/api/sessions` (`getSessions`), `/api/sessions/` (session detail/history), `/api/events` (`connectEvents`), `/api/prompt`, `/api/interrupt`, `/api/permission-response`, `/api/question-response`. `getHistory` in `to_pc_service.dart` appends `"/history"` after `/api/sessions/`; there is no `/api/messages/history` literal in this package.
- **HarkDirectClient** (`even_byoa/src/core/hark_v2/hark_direct_client.dart`): `/api/auth/get-session`, `/api/conversations/main`, `/api/messages/history?`, `/api/messages/send?` (`sendFor`). Separately, the `/api/messages/history` (no query) literal is referenced in `even/pages/even_byoa/host/hark_reply_shape.dart`.
- **MuseDirectClient** (`even_byoa/src/core/muse_v2/muse_direct_client.dart`): `/api/auth/check`, `/api/session`, `/api/hatch/vm/wake`, `/api/hatch/token`. `sendFor` does not POST to `/api/messages/send?` but to a separate path `/chat/stream` (outside the catalog's `/api` prefix filter).
- **Related non-`/api` paths in the same family**: MuseDirectClient `MuseSessionConversation::history` uses `/chat/history?`, `AssistantPairing` uses `/auth/poll`, the Even app's `EvenAppGrokDirectAccess::httpClient` uses `/aiserver.v1.GrokBotService/ListGrokBotTranscriptEntries`, and the debug local `ConversateAudioHttpServer` uses `/conversate-audio/{start,status,stop,audio}`. These fall outside the catalog's `/api`, `/v2`, `/v1`, `/g` prefixes, so they were not added to the JSON catalog, but they are left here for understanding the transport layer.
- **Interpretation note**: `/api/messages/history` is a path from the Hark reply shape/client, while ToPcService history has the form `/api/sessions/.../history`. The exact base URL/headers/message format depends on the PC agent or Hark/Muse server implementation and is not fully confirmed from this app binary alone. It is a separate transport layer from the G2 Terminal protocol (0x30).

## 9. Relationship between the official app and the example app

- The official app uses the APIs above to provide account sync, cloud aggregation, the EvenHub store, the Conversate knowledge base, and so on.
- The example app is designed to function **without an Even account, login, token, or server** and does not call these APIs. Translation/weather/calendar/notes/quicklist/AI/ASR are replaced with local test doubles (`MockBackend`), and health data and GoMore with `GoMoreLocal`/R1 RAW.
- If the cloud API is to be reconstructed in a future version, re-extract the path catalog with `knowledge/tools/analysis/extract_cloud_endpoints.py`, compare the old and new catalogs as with `schema_diff.py`, and fill in schemas from asm and request logs starting with high-priority APIs (authentication/token/notes/teleprompt/translation/health/Conversate/EvenHub).
