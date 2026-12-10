# BuildLex AI v2 — 건축법령 해석 AI

건축 관련 법령과 전국 지자체 조례를 **조문 근거로** 답하는 AI 서비스입니다. 하이브리드 검색(BM25 + 시맨틱 + RRF), 국가법령정보 Open API 연계, 6단계 에이전트 파이프라인, 멀티턴 대화로 구성됩니다.

> 답변은 법률 자문이 아니며 인허가 가능성을 확정하지 않습니다.

## 무엇이 달라졌나 (v1 → v2)

| | v1 | v2 |
|---|---|---|
| 데이터 | 질문마다 법제처 API로 법령 전문을 실시간으로 받아 옴 (느리고 자주 실패) | **legalize-kr 스냅샷을 미리 색인** (국가법령 86개 파일·5,425개 조문, 전국 243개 지역 조례 454건·22,208개 조문) |
| 현행성 | 최신 공포본 = 현행으로 취급 | git 연혁에서 **오늘 시행 중인 버전**을 고르고, 시행 예정 개정은 따로 경고 |
| 검색 | 부분 문자열 일치 + 질문별 수작업 점수 | **BM25(어절 + 음절 bigram, 조문 제목 가중) × 여러 질의 변형 + 벡터(의미) 검색 → RRF 융합 → AI 재순위**. 벡터는 국가법령·전국 조례 전부(약 4만 행) |
| 연결 | 없음 | 법→시행령→시행규칙 **위임 그래프(11,942개 인용 링크)**, 별표, 조례 자동 확장 |
| 검증 | 근거 번호 범위만 확인 | 근거 번호와 **인용 조문의 실제 존재 여부**를 기계적으로 검증, 품질 평가 후 **자동 재검색** |
| 화면 | 단일 폼 | 대화형 화면: 대화 기록, 6단계 진행 표시, 근거 패널, 대지 조건 기억, 다크 모드, 모바일 |

검색 정확도는 AI 없이 규칙 기반 질의 분석만 켠 상태에서 같은 코퍼스로 쟀습니다. 정답 조문이 상위 5개 안에 들어간 비율(Recall@5)입니다.

| 평가셋 | v1 알고리즘 | v2 |
|---|---|---|
| 개발셋 43문항 (`tests/gold.json`) | 0.58 | **0.84** |
| 튜닝에 쓰지 않은 검증셋 15문항 (`tests/heldout.json`) | 0.60 | **0.73** |

실서비스에서는 Gemini 질의 분석·재순위·임베딩이 더해져 수치가 더 올라가는 것이 정상입니다. 위 수치는 그 부분을 뺀 하한선입니다. 확인하려면 `npm run eval`, `npm run eval -- tests/heldout.json`을 실행하세요.

## 6단계 파이프라인

```
질문 ─▶ ① 질의 분석     일상어→법령용어 확장, 대지 조건 추출, 관련 법령 추정, 후속 질문 복원
      ─▶ ② 법령 검색     BM25(원문·확장·하위질의) + 벡터(한국어 임베딩, 조례 포함) → RRF(k=60) → LLM 재순위(0~3점)
      ─▶ ③ 연결 조문     인용 그래프로 상·하위 위임 조문과 별표 추가, 지역 조례(시·군·구 + 광역) 검색
                        별표 본문과 법제처 법령해석례는 Open API로 실시간 조회
      ─▶ ④ 답변 생성     ## 결론 / 근거 법령 / 세부 해석 / 추가 확인 사항, 모든 요건에 [n]
      ─▶ ⑤ 인용 검증     [n] 범위, 「법령」 제N조가 현행 조문에 실제로 있는지, 근거 밖 조문 언급
      ─▶ ⑥ 품질 평가     근거 충실성 채점 → "자동 재검색" 모드면 부족한 쟁점을 다시 검색해 재작성
```

- 키가 없으면: AI 없이 **검색 전용 모드**로 동작하고, 관련 조문 목록을 보여 줍니다.
- `MOCK_LLM=1`이면: 모의 답변으로 화면만 확인할 수 있습니다.

## 폴더 구조

```
app/                 Next.js 화면 + API (/api/ask SSE 스트리밍, /api/search, /api/article, /api/regions)
components/          App(대화), Panel(근거·해석례·대지조건), Markdown(인용 칩), RegionPicker
lib/
  tokenize.ts        한국어 토크나이저 (조사 제거 어절 + 음절 bigram)
  bm25.ts            typed-array 역색인 BM25 (본문/제목 2필드)
  corpus.ts          코퍼스 로딩, 조문 → 700자 패시지 분할 색인, 지역 조례 샤드
  search.ts          하이브리드 검색, RRF, 재순위, 위임 그래프 확장, 조례 검색
  dense.ts           벡터 색인 로딩·검색 (int8 양자화, 코사인, 조문별 최대 풀링). 로컬 모델 또는 Gemini
  local-embed.ts     질의 임베딩: 한국어 공개 모델(KoEn-E5-Tiny)을 서버에서 직접 실행 (API 비용 0)
  analyze-rules.ts   규칙 기반 질의 분석, 대지 조건 추출
  lexicon.ts         일상어→법령용어 사전, 주제→법령 힌트
  pipeline.ts        6단계 에이전트 오케스트레이션
  prompts.ts         에이전트별 프롬프트
  verify.ts          인용 검증 (환각 게이트)
  law-api.ts         국가법령정보 Open API (별표 본문, 법령해석례)
data/
  law-list.ts        색인 대상 법령 목록 / 조례 종류
  index/             빌드된 코퍼스 (national.json, ord/*.json, regions.json, embeddings-national.*, ord-emb/*)
  model/koen-e5-tiny/ 질의 임베딩 모델 (Apache-2.0, int8 38MB)
  knowledge/notes.json  운영지식 메모 (검토 후 추가·수정)
scripts/
  fetch-sources.sh   legalize-kr / ordinance-kr 원본 받기
  build-corpus.ts    조문 파싱, 현행 버전 선택, 인용 그래프 생성
  embed_local.py     벡터 색인 생성 — 로컬 모델, 키·비용 없음 (기본)
  embed.ts           벡터 색인 생성 — Gemini 임베딩 API (선택)
  eval-rag.ts        RAG 평가: BM25 / 벡터 / 하이브리드의 정확도와 AI 입력 분량
  eval-retrieval.ts  검색 정확도 평가
docs/refresh-corpus.workflow.yml       매주 코퍼스 자동 갱신 (.github/workflows로 옮겨 사용)
```

## 도면 법규검토 (/review)

건축허가 도서 PDF를 시트별로 판독하고 국가 법령·조례로 검증해 **보완요구서(안)**을 만듭니다. 단계마다 산출물 하나를 남기고, 다음 단계는 산출물만 읽습니다.

| 단계 | 처리 | 산출물 |
|---|---|---|
| 1 추출·도면목록 | 브라우저 pdf.js로 텍스트 레이어 추출, 도면번호를 못 읽은 페이지는 표제란 이미지 판독 | `sheet-manifest.json` |
| 2 시트별 검토 | 분야 그룹(건축개요·면적 / 배치·주차·조경 / 입면·단면 / 구조) 3개씩 병렬, 체크리스트 기준 판독(텍스트 레이어 + 이미지) | `sheet_findings.json` |
| 3A 국가 법령 | 시행령 조문 원문에서 기준값을 파싱해 코드로 계산 | `state_compliance.json` |
| 3B 자치법규 | 조례 조문 탐색(3: 본문 확인, 2: 별표 미수록, 1: 국가 기준만), 상위법 초과 시 충돌 표시 | `city_compliance.json` |
| 4 보완요구서 | 근거 없는 지적 제외, 판독 신뢰도 LOW는 [판독 확인], 구조·판단 항목은 [검토자: …] | `draft_corrections.json/.md`, `review_summary.json` |

- 체크리스트: `lib/review/checklists/*` (항목별 요건·근거 조문·판독 위치·흔한 오류·법적/판독 신뢰도)
- 법령 지식: `lib/review/skills/korea-building.ts`(국가), `local-ordinance.ts`(조례), `parking-table.ts`(주차장법 시행령 별표 1 내장표 — 법제처 API 원문이 있으면 그쪽을 우선)
- 흐름: `lib/review/flows/plan-review.ts`, API: `app/api/review/{manifest,sheet-review,compliance,draft}`
- 시험 도면: `python3 scripts/make-test-drawings.py` (가상 도면 2종, 정답값 `tests/drawings/*.truth.json`), `npm test`

## BIM 법규검토 (/bim)

Revit에서 내보낸 **IFC 모델**을 브라우저에서 3D로 보고, 국내 법규로 **요소 단위** 자동 검토합니다. 자세한 조사·설계·Revit 설정은 [docs/bim-review.md](docs/bim-review.md)를 보세요.

- **엔진**: Solibri 방식 룰셋(룰 템플릿 × 요소 → 이슈·심각도·BCF). 기준값은 코퍼스의 현행 조문에서 파싱하고, 조례는 지역별로 자동 적용합니다.
- **국내 적용**: 싱가포르 CORENET X(IFC-SG)처럼 `BuildLex_KR` 속성 세트 + Revit 공유 매개변수·IFC 내보내기 설정 + IDS 1.0 정보 요건(`public/bim/`).
- **3D 뷰어**: web-ifc(That Open Engine) + three.js, Web Worker에서 해석(파일은 서버로 보내지 않음). 층 분리·단면·X-ray·실 표시, 문제 요소 강조, 보행거리 히트맵과 최단 경로, 정북 일조 사선.
- **검토 항목 18개**: 건폐율·용적률·접도·조경·주차대수, 정북 일조(3D), 직통계단 보행거리·2개소, 계단 유효너비·단 치수·계단참·양옆 난간, 복도 유효너비, 거실 반자높이, 채광·환기 창, 옥상·노대 난간, 주출입구 유효폭, 주차구획 크기.
- **입지·용도(지도에서 대지 선택)**: 지도에서 필지를 누르면 브이월드 토지이용계획으로 용도지역·지구·구역을 채우고, 용도지역 허용 용도(시행령 별표 2~22 원문 파싱), 용도지구 조례 제한, 개발제한구역 등 용도구역, 지구단위계획(결정조서 값 입력 또는 AI 읽기 + 원문 대조), 교육환경보호구역, 맹지·도시계획시설 저촉을 검토합니다. 29개 용도 "이 땅에 지을 수 있는 용도" 표도 보여 줍니다. 코드: `lib/land/*`, `components/land/*`, API `app/api/land/*`. 설명은 [docs/bim-review.md §9](docs/bim-review.md).
- **내보내기**: BCF 2.1(.bcfzip — Revit·Solibri·Navisworks에서 문제 요소로 이동), 보완요구서(.md), 결과 JSON.
- 코드: `lib/bim/*`(읽기·측정·법령 파싱·룰), `components/bim/*`(워커·뷰어·화면·BCF), API `app/api/bim/check`
- 샘플: `public/bim/sample-a-compliant.ifc`(근생, 적합), `sample-b-violations.ifc`(공동주택, 위반 14건) — `python3 scripts/make-test-ifc.py`

## MCP (Claude·Revit에서 도구로)

`mcp/`는 웹과 같은 검토 엔진을 Claude 데스크톱 확장(`.mcpb`)으로 내놓습니다. 도구는 `review_ifc`, `construction_plan`, `ask_building_law`, `design_limits`, `list_regions`입니다.

- IFC 측정은 사용자 컴퓨터에서, 판정·조문·AI는 이 서버에서 합니다.
- 검토 결과에 위반 부재의 Revit ElementId가 들어 있어, Revit MCP(RevitCortex 등)로 그 부재를 바로 선택·수정할 수 있습니다.
- 빌드: `cd mcp && npm install && npm run build`
- 자세한 설명: [mcp/README.md](mcp/README.md)

## 실행

```bash
npm install
cp .env.example .env.local        # GEMINI_API_KEY, LAW_API_OC 입력
npm run dev                       # http://localhost:3000
```

코퍼스(`data/index`)는 저장소에 포함되어 있습니다. 새로 만들려면 다음을 실행합니다.

```bash
bash scripts/fetch-sources.sh ../sources
LEGALIZE_DIR=../sources/legalize-kr ORDINANCE_DIR=../sources/ordinance-kr LAW_API_OC=발급키 npm run corpus
python3 scripts/embed_local.py --model <KoEn-E5-Tiny 폴더>  # 벡터 색인 (국가 15,791행 + 조례 25,506행, CPU 약 1시간)
npm run eval:rag                  # BM25 vs 하이브리드 정확도·경제성
npm run eval:tokens               # 법령 전문 투입 vs RAG 토큰·비용 (docs/token-economy.md)
npm test && npm run eval
```

`LAW_API_OC`를 넣고 corpus를 빌드하면 **별표 본문까지 색인**됩니다(권장). 예를 들어 건축법 시행령 별표 1(용도별 건축물의 종류)이 여기에 해당합니다. 키가 없으면 별표는 제목만 색인되고, 답변할 때 API로 조회하거나 첨부 링크로 안내합니다.

## Vercel 배포

1. 이 저장소를 Vercel에 Import합니다. Framework는 Next.js입니다.
2. Environment Variables에 다음을 넣습니다. 키는 `NEXT_PUBLIC_` 접두어 없이 서버 전용으로 둡니다.
   - `GEMINI_API_KEY`
   - `GEMINI_MODEL`
   - `LAW_API_OC`
   - (선택) `GEMINI_FAST_MODEL`
   - (선택, 지도 대지 선택) `VWORLD_API_KEY`, `VWORLD_DOMAIN`(키에 등록한 서비스 URL), `VWORLD_MAP_KEY`. 함수 지역은 `vercel.json`에서 `icn1`(서울)로 고정했습니다.
3. `/api/ask`는 `maxDuration = 60`입니다. 자동 재검색 모드는 시간이 더 걸릴 수 있으니, 가능하면 Pro 플랜에서 더 긴 실행 시간을 쓰세요.
4. 코퍼스 파일은 `next.config.ts`의 `outputFileTracingIncludes`로 서버 함수에 포함됩니다(약 45MB).

매주 코퍼스 자동 갱신: `docs/refresh-corpus.workflow.yml`을 GitHub 웹에서 `.github/workflows/refresh-corpus.yml`로 옮기고, Actions 시크릿(`LAW_API_OC`, `GEMINI_API_KEY`)을 등록하세요. 매주 코퍼스를 새로 빌드해 커밋하고, Vercel이 자동으로 다시 배포합니다. (워크플로 파일은 토큰 권한 문제로 웹 화면에서 추가해야 합니다.)

## 확장 방법

- **법령 추가**: `data/law-list.ts`에 legalize-kr 폴더명을 추가한 뒤 `npm run corpus`를 실행합니다.
- **운영지식**: `data/knowledge/notes.json`에 `{id, title, tags(정규식), text, refs}`를 추가합니다. 전문가 검토를 거친 내용만 넣으세요. 답변에서는 "(운영지식)"으로 표시되고, 법적 근거 번호로는 쓰이지 않습니다.
- **평가셋**: `tests/gold.json`에 `{q, gold:[조문 id]}`를 추가합니다. 조문 id 형식은 `법령키#조번호`입니다(예: `건축법시행령#3의2`, `주차장법시행령#별표1`).
- **동의어**: `lib/lexicon.ts`에 일반적인 어휘 대응만 추가합니다. 특정 질문의 답을 넣지 않습니다.

## 데이터 출처

- 법령·자치법규 원문: 국가법령정보센터. legalize-kr의 Git 스냅샷(https://github.com/legalize-kr)을 거쳐 받습니다. 법령은 저작권법 제7조에 따라 보호받지 않는 저작물입니다.
