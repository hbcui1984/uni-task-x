// 仅由 WEB 条件编译分支导入。showPicker 需要在原始点击事件中同步调用。
// 打开浏览器原生日期选择器，value 为初始日期字符串，position 为定位坐标，onChange 接收选中的日期字符串。
// 返回可主动关闭并清理临时控件的函数。
export function openWebDatePicker(value, position, onChange) {
	const input = document.createElement('input')
	input.type = 'date'
	input.value = value || ''
	Object.assign(input.style, {
		position: 'fixed', width: '1px', height: '1px', opacity: '0', padding: '0', border: '0', zIndex: '9999',
		left: position?.left == null ? '50%' : `${position.left}px`,
		top: position?.top == null ? '50%' : `${position.top}px`
	})
	let blurTimer
	// 清除失焦计时器和事件处理器，再移除临时日期输入框。
	function close() {
		clearTimeout(blurTimer)
		input.onblur = input.onchange = input.oncancel = null
		input.remove()
	}
	// 读取新日期并先清理控件，再交给调用方处理。
	input.onchange = () => {
		const date = input.value
		close()
		onChange(date)
	}
	input.oncancel = close
	// 失焦后延迟清理，给随后的日期变更事件留出处理时间。
	input.onblur = () => { blurTimer = setTimeout(close, 200) }
	document.body.appendChild(input)
	input.focus({ preventScroll: true })
	try {
		input.showPicker()
	} catch {
		// 浏览器无法直接打开原生选择器时，尝试用点击触发。
		input.click()
	}
	return close
}
