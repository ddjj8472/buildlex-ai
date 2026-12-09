# BuildLex MCP

**사용자의 AI(Claude·ChatGPT·Gemini 구독 등)가 두뇌, BuildLex는 엔진**인 MCP 서버(Claude 데스크톱 확장 `.mcpb`)입니다.

- 기본(권장) 모드에서 BuildLex 서버는 **AI를 한 번도 부르지 않습니다.**
  - 법규 질문: `search_law`가 웹 답변과 같은 근거 묶음(검색·연결 조문·법령 구조·조문 연혁·입법 취지·해석례·법리 노트)과 작성 방법을 돌려주고, 답은 사용자의 AI가 씁니다.
  - 모델 검토·법규 한도·시공 점검계획: 원래 규칙 엔진이라 AI가 필요 없습니다.
- 그래서 MCP로 쓰는 사람에게는 우리 AI 비용이 들지 않고, 사용자가 이미 쓰는 AI 구독으로 돌아갑니다.
- 서버 AI로 답까지 받고 싶으면 확장 설정에서 `서버 AI 답변 도구`를 켜면 `buildlex_answer`가 생깁니다.
- 판정은 규칙 엔진, 근거는 BuildLex 검색, 설명은 사용자의 AI입니다. 근거 묶음과 작성 원칙은 웹과 같지만, 결론 문장의 품질은 사용하는 AI에 따라 달라질 수 있습니다(웹 파이프라인의 해석례 정답률 95%는 서버 AI 기준).

## 왜 MCP인가 (지금과 다른 점)

| | 웹(지금) | MCP |
|---|---|---|
| 모델 전달 | 사람이 Revit에서 IFC를 내보내 웹에 업로드 | AI가 Revit MCP로 내보내고 `review_ifc`로 바로 검토 |
| 결과 확인 | 웹 3D 뷰어에서 위반 위치를 보고 Revit으로 돌아가 찾음 | 결과의 `revit_id`로 AI가 Revit에서 그 부재를 선택·색칠 |
| 수정·재검토 | 사람이 고치고 다시 내보내 다시 업로드 | 대화 한 번으로 수정 → 재검토 루프 |
| 엔진 | BuildLex 서버 | **같은 서버**(규칙·코퍼스·조례·AI 동일) |

- 측정(IFC → 층·면적·높이·이격·보행거리…)은 웹에서는 브라우저가, MCP에서는 이 컴퓨터가 합니다. 코드는 같습니다(`lib/bim/analyze.ts`).
- 판정과 근거 조문은 서버가 합니다. 서버를 고치면 MCP도 바로 따라갑니다. 측정 코드를 고쳤을 때만 확장을 다시 빌드합니다.
- Revit 조작은 RevitCortex 같은 Revit MCP가 맡습니다. 두 서버는 코드를 합치지 않고 **부재 ID(Revit ElementId = IFC Tag, IFC GUID)** 로 연결됩니다.

## 도구

| 도구 | 하는 일 | 서버 경로 |
|---|---|---|
| `review_ifc` | IFC 파일 법규 검토 — 규칙별 판정, 법정 기준, 근거 조문, 위반 부재(revit_id·ifc_guid) | `/api/bim/check` |
| `construction_plan` | 모델 물량으로 시공 점검계획(KCS·산업안전보건기준 근거) | `/api/bim/construction` |
| `search_law` | 법규 근거 묶음 + 작성 방법(서버 AI 없음) — 답은 사용자 AI가 작성 | `/api/engine/evidence` |
| `get_article` | 조문 전문·시행일·인용 관계 | `/api/article` |
| `buildlex_answer` (설정에서 켤 때만) | 서버 AI 파이프라인으로 답까지 | `/api/ask` |
| `design_limits` | 대지 법규 한도(건폐율·용적률 조례, 정북 일조, 공지, 조경, 주차) | `/api/design/limits` |
| `list_regions` | 조례 지역 키 찾기 | `/api/regions` |
| `server_status` | 서버 연결·인증 확인 | `/api/regions` |

## 프롬프트

- `building_law_answer`: search_law로 근거를 받아 작성 방법대로 답하기
- `revit_review_loop`: Revit MCP로 내보내기 → review_ifc → 위반 부재 표시 → 수정 → 재검토

## 설치

1. `buildlex.mcpb`를 두 번 클릭하거나, Claude 데스크톱 → 설정 → 확장 프로그램에 끌어다 놓고 **설치**
2. 설정에서 서버 주소(기본값 그대로)와, 배포에 Vercel 인증이 걸려 있으면 보호 우회 토큰을 넣기
3. 새 대화에서 "BuildLex 연결 확인해 줘" → `server_status`

## 시연 순서 (Revit + RevitCortex)

1. Revit에서 모델을 열고 RevitCortex 애드인을 켠다.
2. "열린 모델을 IFC로 내보내서 BuildLex로 검토해 줘" → RevitCortex `ifc_export_with_configuration` → `review_ifc`
3. "부적합 부재를 Revit에서 빨간색으로 표시해 줘" → 결과의 `revit_id`로 RevitCortex `color_elements`·선택
4. "옥상 난간을 1.2m로 고치고 다시 검토해 줘" → RevitCortex로 수정 → 다시 내보내기 → `review_ifc`

## 빌드

```bash
cd mcp && npm install && npm run build   # → mcp/build/buildlex.mcpb
```
