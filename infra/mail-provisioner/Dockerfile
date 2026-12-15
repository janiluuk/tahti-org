FROM docker:cli
RUN apk add --no-cache python3
COPY provisioner.py /provisioner.py
USER root
CMD ["python3", "-u", "/provisioner.py"]
