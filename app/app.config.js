// app.json 이 설정의 정본이다(버전은 scripts/set-version.mjs 가 고친다). 여기서는 빌드 때만 정하는 값을 얹는다.
//   EXPO_PUBLIC_LISTUP_BASE_URL — 웹을 하위 경로에 올릴 때(따로 올리는 웹 클라이언트, scripts/build-webclient.mjs: "/ListUp").
module.exports = ({ config }) => {
  const baseUrl = process.env.EXPO_PUBLIC_LISTUP_BASE_URL;
  if (!baseUrl) return config;
  return { ...config, experiments: { ...config.experiments, baseUrl } };
};
