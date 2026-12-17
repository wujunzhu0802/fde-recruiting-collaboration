"""生产入口：从 PORT 读取端口，供托管部署直接启动。"""
import os
import uvicorn

if __name__ == '__main__':
    uvicorn.run('workbench.app:app', host='0.0.0.0', port=int(os.environ.get('PORT', '8000')))
