# Dashboard

저조도 이미지 복원 웹 서비스의 대시보드입니다.

# 배포 환경 (Vercel)

![Next.js](https://img.shields.io/badge/Next.js-000000?style=for-the-badge\&logo=next.js\&logoColor=white)
![React](https://img.shields.io/badge/React-20232A?style=for-the-badge\&logo=react\&logoColor=61DAFB)
![TailwindCSS](https://img.shields.io/badge/TailwindCSS-0EA5E9?style=for-the-badge\&logo=tailwindcss\&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-2F74C0?style=for-the-badge\&logo=typescript\&logoColor=white)

## 제공 기능

1. 저조도 + 초해상도 복원 (Retinexformer + Real-ESRGAN)
2. 얼굴 자동 탐지 (InsightFace)
3. 전후 슬라이더 비교, 얼굴 Crop 생성


개발자용 환경 변수 설정:

```
NEXT_PUBLIC_API_URL_V1=/api/v1   # v2 백엔드를 쓰려면 /api/v2
FACE_URL=http://localhost:3000/api/mock/detect_faces   # 실제 탐지: ml/start.sh가 출력한 FACE_URL
```


## 보안(수정 필요)

* 모든 이미지 업로드·전송은 **직접 FastAPI 서버로만 전달**
* 외부 저장 없음, 복원 결과는 즉시 URL로 반환
* 클라이언트에서만 미리보기와 Crop 수행


## 실행

```bash
git clone https://github.com/grapeve12/illuminate.git && cd illuminate/frontend
npm install
npm run dev
```

## License

MIT License — 자유롭게 사용 및 확장 가능합니다.