# BuildLex AI

건축 법령·조례를 조문 근거로 답하고, BIM 모델을 국내 법규로 자동 검토하는 서비스입니다.

https://buildlex-ai.vercel.app

> 결과는 자동 검토 초안이며 법률 자문이 아닙니다.

## 기능

- **법령 질의**: 법령 135개와 전국 243개 지역 조례를 검색해 근거 조문과 함께 답합니다.
- **BIM 법규검토** (`/bim`): Revit IFC를 3D로 열어 건폐율, 용적률, 정북 일조, 피난, 계단, 채광 등을 부재 단위로 판정하고 보완요구서로 내보냅니다.
- **시공 점검**: 같은 모델에서 층별 타설·검측 계획과 추락 위험 지점을 시방서와 안전 규칙 근거로 만듭니다.
- **자동설계**: 대지와 요구사항 한 줄로 법규 안의 대안을 만들고 같은 엔진으로 다시 검토합니다.
- **MCP** (`mcp/`): 위 기능을 Claude 데스크톱 확장으로 씁니다.

## 실행

```bash
npm install
cp .env.example .env.local   # GEMINI_API_KEY, LAW_API_OC
npm run dev                  # http://localhost:3000
npm test
```

자세한 설명은 `docs/`와 `mcp/README.md`에 있습니다.
