/**
 * 汇总 import 所有 jobType handler，触发各自的 registerJobHandler 自注册。
 * Worker 在绑定队列前统一加载并检查覆盖。
 */
import './delay-wake';
import './task-timeout';
import './trigger-dispatch';
import './external-dispatch';
import './subprocess-spawn';
import './subprocess-join';
import './node-listener-delivery';
import './webhook-delivery';
import './compensation-action';
import './automation-action';
import './schedule-launch';
