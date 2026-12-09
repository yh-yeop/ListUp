/**
 * 안드로이드 공유 대상 — 갤러리·파일 앱의 「공유」에서 ListUp 을 고르면 내 파일함으로 올린다.
 *
 * 인텐트 필터(ACTION_SEND·SEND_MULTIPLE)는 app.json 의 `android.intentFilters` 가 넣는다. 여기서는 받은 공유
 * 인텐트를 앱이 읽을 수 있는 모양으로 바꾼다: React Native 의 Linking 은 **보기(VIEW) 인텐트의 주소만** JS 로
 * 넘기므로, MainActivity 가 공유 인텐트를 `listup://share?items=…|text=…` 보기 인텐트로 바꿔 넘긴다.
 * 그러면 expo-router 가 `/share` 화면(app/app/share.tsx)을 연다 — 네이티브 의존성을 더하지 않는다.
 *
 * android/ 는 prebuild 가 매번 새로 만들므로(scripts/build-android.mjs) 손으로 고치지 않고 이 플러그인이 넣는다.
 * 틀(MainActivity.kt)이 바뀌어 넣을 자리를 못 찾으면 빌드를 멈춘다 — 말없이 빠지면 공유가 조용히 안 된다.
 */
const fs = require('node:fs');
const path = require('node:path');
const { withDangerousMod, withMainActivity } = require('expo/config-plugins');

const HELPER = (pkg) => `package ${pkg}

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import org.json.JSONArray
import org.json.JSONObject

/**
 * 공유 인텐트(ACTION_SEND·SEND_MULTIPLE)를 listup://share 보기 인텐트로 바꾼다 — app/plugins/with-share-target.js 가 만든 파일.
 * 파일은 주소(content://)·이름·종류·크기를 items(JSON)로, 글·링크는 text 로 넘긴다. 읽기 권한은 보낸 앱이 이 앱에
 * 준 것이라 인텐트를 바꿔도 남는다.
 */
object ListUpShare {
  /** 한 번에 받는 파일 수 — 주소 길이가 끝없이 길어지지 않게. */
  private const val MAX_ITEMS = 100

  fun rewrite(context: Context, intent: Intent?): Intent? {
    if (intent == null) return null
    val action = intent.action
    if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) return intent

    val uris = ArrayList<Uri>()
    try {
      if (action == Intent.ACTION_SEND) {
        @Suppress("DEPRECATION")
        (intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM))?.let { uris.add(it) }
      } else {
        @Suppress("DEPRECATION")
        intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)?.forEach { if (it != null) uris.add(it) }
      }
    } catch (e: Exception) {
      // 모양이 다른 EXTRA_STREAM 은 없는 것으로 본다.
    }

    val items = JSONArray()
    for (uri in uris.take(MAX_ITEMS)) {
      val item = JSONObject()
      item.put("uri", uri.toString())
      val (name, size) = describe(context, uri)
      item.put("name", name ?: uri.lastPathSegment ?: "")
      item.put("size", size)
      item.put("mime", try { context.contentResolver.getType(uri) } catch (e: Exception) { null } ?: intent.type ?: "")
      items.put(item)
    }
    val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()

    val builder = Uri.Builder().scheme("listup").authority("share")
    if (items.length() > 0) builder.appendQueryParameter("items", items.toString())
    else if (!text.isNullOrBlank()) builder.appendQueryParameter("text", text.take(8000))
    // 같은 것을 다시 공유해도 새 주소가 되게 — 화면이 같은 주소면 다시 열지 않는다.
    builder.appendQueryParameter("at", System.currentTimeMillis().toString())

    val view = Intent(Intent.ACTION_VIEW, builder.build())
    view.setClass(context, MainActivity::class.java)
    view.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    intent.clipData?.let { view.clipData = it }
    return view
  }

  private fun describe(context: Context, uri: Uri): Pair<String?, Long> {
    try {
      context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) {
          val nameAt = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
          val sizeAt = cursor.getColumnIndex(OpenableColumns.SIZE)
          val name = if (nameAt >= 0 && !cursor.isNull(nameAt)) cursor.getString(nameAt) else null
          val size = if (sizeAt >= 0 && !cursor.isNull(sizeAt)) cursor.getLong(sizeAt) else 0L
          return Pair(name, size)
        }
      }
    } catch (e: Exception) {
      // 이름을 못 읽으면 주소의 끝 조각을 쓴다.
    }
    return Pair(null, 0L)
  }
}
`;

function fail(what) {
  throw new Error(`with-share-target: MainActivity.kt 에서 ${what} 자리를 찾지 못했습니다 — Expo 틀이 바뀌었으면 app/plugins/with-share-target.js 를 맞춰 주세요.`);
}

/** MainActivity.kt 에 공유 인텐트 바꾸기를 넣는다. 이미 넣었으면 그대로. */
function patchMainActivity(source) {
  if (source.includes('ListUpShare.rewrite')) return source;
  let next = source;

  const superCall = /(\n[ \t]*)super\.onCreate\((null|savedInstanceState)\)/;
  if (!superCall.test(next)) fail('super.onCreate(…)');
  // 앱이 꺼져 있다가 공유로 켜질 때 — React 가 처음 주소를 읽기 전에 바꿔 둔다.
  next = next.replace(superCall, (match, indent) => `${indent}intent = ListUpShare.rewrite(this, intent)${match}`);

  const classOpen = /class MainActivity\s*:\s*ReactActivity\(\)\s*\{\n/;
  if (!classOpen.test(next)) fail('class MainActivity');
  // 앱이 켜져 있을 때 들어온 공유(singleTask) — 바꾼 인텐트를 넘겨야 Linking 이 주소를 알린다.
  next = next.replace(
    classOpen,
    (match) =>
      `${match}  override fun onNewIntent(intent: Intent) {\n    val rewritten = ListUpShare.rewrite(this, intent) ?: intent\n    setIntent(rewritten)\n    super.onNewIntent(rewritten)\n  }\n\n`,
  );

  if (!/^import android\.content\.Intent$/m.test(next)) {
    const firstImport = /^import /m;
    if (!firstImport.test(next)) fail('import');
    next = next.replace(firstImport, 'import android.content.Intent\nimport ');
  }
  return next;
}

module.exports = function withShareTarget(config) {
  config = withMainActivity(config, (mod) => {
    if (mod.modResults.language !== 'kt') {
      throw new Error('with-share-target: MainActivity 가 Kotlin 이 아닙니다.');
    }
    mod.modResults.contents = patchMainActivity(mod.modResults.contents);
    return mod;
  });
  return withDangerousMod(config, [
    'android',
    async (mod) => {
      const pkg = mod.android?.package;
      if (!pkg) throw new Error('with-share-target: android.package 가 없습니다.');
      const dir = path.join(mod.modRequest.platformProjectRoot, 'app', 'src', 'main', 'java', ...pkg.split('.'));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'ListUpShare.kt'), HELPER(pkg));
      return mod;
    },
  ]);
};

module.exports.patchMainActivity = patchMainActivity;
