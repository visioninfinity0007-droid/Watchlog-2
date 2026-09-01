# WatchLog report and document service.
FROM python:3.12-slim
WORKDIR /app
RUN pip install --no-cache-dir "psycopg[binary]>=3.1" "requests>=2.31" "reportlab>=4.2"
COPY daily_report.py email_template.py analytics_reporting.py documents.py serve.py ./
ENV PORT=8630
EXPOSE 8630
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8630/',timeout=4).status==200 else 1)"
# Channel delivery stays dry-run until REPORT_SEND=true. Document generation
# and tenant archiving run regardless, so the SaaS report history is complete.
CMD ["python", "serve.py"]
