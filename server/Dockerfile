FROM python:3.11-slim

WORKDIR /app

COPY requirements.lock .
RUN pip install --no-cache-dir --require-hashes -r requirements.lock

COPY main.py store.py .
COPY planner ./planner

RUN groupadd --system app \
    && useradd --system --gid app app \
    && mkdir -p /data \
    && chown app:app /data

USER app

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=2)" || exit 1

# Container-internal bind only; host exposure is controlled by the compose
# loopback bind (127.0.0.1 by default, TAMWIN_BIND opt-in widen).
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
