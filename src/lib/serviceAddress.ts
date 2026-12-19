/**
 * 全项目统一本地服务标准地址。
 * 开发服务器、预览服务器与文档示例均以此为准，禁止在其他位置散落硬编码本地地址。
 */
export const LOCAL_SERVICE_ORIGIN = 'http://localhost:5180';

const hostAndPort = LOCAL_SERVICE_ORIGIN.replace(/^https?:\/\//, '');
export const LOCAL_SERVICE_HOST = hostAndPort.split(':')[0];
export const LOCAL_SERVICE_PORT = Number(hostAndPort.split(':')[1]);
