import { useEffect, useState } from 'react';
import { TaskQueueService } from '@/services/TaskQueueService';

export function useTaskQueueCount() {
  const [count, setCount] = useState(0);

  useEffect(() => {
    const unsubscribe = TaskQueueService.subscribe((tasks) => {
      const active = tasks.filter(t => t.status === 'queued' || t.status === 'running').length;
      setCount(active);
    });

    void TaskQueueService.getTasks().then((tasks) => {
      const active = tasks.filter(t => t.status === 'queued' || t.status === 'running').length;
      setCount(active);
    });

    return unsubscribe;
  }, []);

  return count;
}
