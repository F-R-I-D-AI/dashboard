// 얼굴 탐지 서버(ml/Face-Detection)로 요청을 전달한다.
export async function POST(req: Request) {
  const res = await fetch(process.env.FACE_URL!, {
    method: "POST",
    body: await req.formData(),
  });
  return new Response(res.body, {
    status: res.status,
    headers: { "Content-Type": "application/json" },
  });
}
