# Laya (convaiinnovations/laya) behind the Jev-compatible POST /v1/systemone.
# CPU: on aarch64 PyPI's torch is the CPU build, which keeps the GPU for vLLM;
# a 421M encoder answers in tens of milliseconds there.
FROM python:3.12-slim
RUN pip install --no-cache-dir "laya[serve]==0.4.1"
ENV LAYA_HOST=0.0.0.0 LAYA_MODELS=english
EXPOSE 8000
CMD ["laya-serve"]
