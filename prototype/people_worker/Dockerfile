FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
# OpenCV Zoo models, pinned by SHA-256: YuNet face detector (MIT), SFace face templates (Apache-2.0),
# YOLOX person detector and Youtu person re-identification (both Apache-2.0).
ADD --checksum=sha256:8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4 \
    https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx \
    /app/models/face_detection_yunet_2023mar.onnx
ADD --checksum=sha256:0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79 \
    https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_recognition_sface/face_recognition_sface_2021dec.onnx \
    /app/models/face_recognition_sface_2021dec.onnx
# Same-day follow-on by look (0222): YOLOX-S person boxes (Apache-2.0) and Youtu person
# re-identification (Apache-2.0).
ADD --checksum=sha256:c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063     https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/object_detection_yolox/object_detection_yolox_2022nov.onnx     /app/models/object_detection_yolox_2022nov.onnx
ADD --checksum=sha256:0579683334d4b9440221606dcb461656dd0dc64143b18f48faedaced9b4f580d \
    https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/person_reid_youtureid/person_reid_youtu_2021nov.onnx \
    /app/models/person_reid_youtu_2021nov.onnx
RUN chmod 644 /app/models/*.onnx
COPY people_logic.py people_worker.py ./
USER nobody
CMD ["python", "-u", "people_worker.py"]
