"""Exercise the real DSM installer with a fake scheduler and no network."""
import json
import runpy
import sys
from unittest.mock import Mock


installer = runpy.run_path("scripts/install-synology-project.py")["main"]
plan = json.load(sys.stdin)
for module in ("docker_api", "filestation", "task_scheduler"):
    sys.modules["synology_api." + module] = Mock()
scheduler = sys.modules["synology_api.task_scheduler"].TaskScheduler.return_value
scheduler.create_script_task.return_value = {"data": {"id": 17}}
upload = Mock()
installer.__globals__.update(
    _import_synology_api=Mock(),
    _upload_project_files=upload,
    _wait_for_task_result=Mock(return_value={"exit_code": 0}),
    json=Mock(load=Mock(return_value=plan), dumps=json.dumps),
)
installer()
upload.assert_not_called()
scheduler.create_script_task.assert_called_once()
assert scheduler.create_script_task.call_args.kwargs["script"] == plan["deploymentScript"]
scheduler.task_run.assert_called_once_with(task_id=17, real_owner="root")
scheduler.task_delete.assert_called_once_with(task_id=17, real_owner="root")
